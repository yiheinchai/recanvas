// The canvas engine: virtual document → styles → boxes → layout → paint, plus the Host geometry API.

import { topLayer, CElement, CNode, CText, cdoc, setHost, ELEMENT_NODE, TEXT_NODE, type Host, imageHooks, selectorHooks, canvasHooks, svgHooks, isNaturallyFocusable, mirrorHooks } from './dom';
import { hasSources, pickImage } from './picture';
import { Islands, ISLANDS } from './islands';
import { installFilter } from './raster/filter';
import { containerSize } from './css/containers';
import { StyleEngine, collectStyleTexts, explicitInherit, inheritedChange, dropStyleKey, cloneStyle, ownStyle } from './css/cascade';
import { Animator } from './anim';
import type { ComputedStyle } from './css/computed';
import { matchState, querySelectorAll as qsa, matchesList, parseSelectorList, isTextField } from './css/selector';
import { cellRestyled } from './layout/table';
import { Box, buildBox, anonStyle, bumpBuild, bumpPass, touch, touchNext, passGen, type BuildCtx, type TextFrag } from './layout/box';
import { layoutBox, preLayoutBox, assignWithin, layoutAbsChildren, assignContainingBlocks, bumpGen, fixStaleInternals } from './layout/layout';
import { facesChanged, fontsLoading, measure, onFontLoaded, clearTextCaches, metrics, fontString, lineHeightPx } from './layout/text';
import { deviceInk, layerInk, beginFrame, computeAbsolute, establishesSC, chainOf, transformMatrix, collect, collectAt, collectZ, stable, contentOps, type PaintEnv, type Op, type Layers, radii, wrapTextareaLines } from './paint/paint';
import { bboxOf, hitSvg, matrixIn, outlineOf, rectIn } from './paint/svg';
import type { RasterClient } from './raster/client';
import { Compositor } from './compositor';
import { Damager } from './damage';
import { viewRoot } from './host';
import { contentText, countAll, countedText } from './counters';
import { fontUnits, resolveLen, viewport, type Len } from './css/values';
import { measureViewport } from './viewport';
import { isDisabled } from './forms';
import { hideContainer, syncTwins, twinFor } from './twins';
import { options } from '../runtime/config';
import { nativeAdd } from '../runtime/listeners';
import { parseColor, isTransparent } from './paint/color';

export interface Hit { el: CElement; box: Box; text?: CText }

type Rect = { x: number; y: number; width: number; height: number };

const raf = (fn: FrameRequestCallback) => requestAnimationFrame(fn);
/** New content in steps (see Engine.deferred): elements styled before containers defer, and in each step after that;
 * how much below the screen is laid out before it is shown (CSS px); how long a step in the background goes on (ms). */
const FIRST_ELEMENTS = 260, STEP_ELEMENTS = 120, EARLY_ELEMENTS = 150, BELOW = 200, STEP_MS = 6;

/** CSS animations run on the document timeline, as in the DOM, where they keep going whatever the page does with its
 * timers (a test's fake clock included). Animation frames are scheduled with a target-less Web Animation, whose
 * finish event arrives with the next rendering update, and timed by document.timeline. */
const animNow = (): number => { const t = document.timeline?.currentTime; return typeof t === 'number' ? t : performance.now(); };
const animFrame = (fn: () => void) => {
  if (typeof Animation === 'function' && typeof KeyframeEffect === 'function' && document.timeline) {
    try { const a = new Animation(new KeyframeEffect(null, null, { duration: 0 }), document.timeline); a.onfinish = () => fn(); a.play(); return; } catch { /* fall back */ }
  }
  requestAnimationFrame(() => fn());
};

/** Attributes that matter to rendering only through selectors. */
const STYLE_ONLY_ATTR = new Set(['class', 'id', 'title', 'role', 'tabindex', 'href', 'target', 'rel', 'draggable', 'for', 'name', 'autocomplete', 'inputmode',
  'enterkeyhint', 'spellcheck', 'autocorrect', 'autocapitalize', 'lang', 'translate', 'method', 'action', 'download', 'hidden', 'open', 'disabled']);
/** Properties that only change painting or hit-testing. */
const PAINT_ONLY = new Set(['backgroundColor', 'color', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'outlineStyle', 'outlineWidth', 'outlineOffset',
  'textDecorationColor', 'textDecorationStyle', 'textDecorationLine', 'boxShadow', 'fill', 'stroke', 'fillOpacity', 'strokeOpacity', 'strokeDashoffset', 'stopColor', 'stopOpacity', 'visibility',
  'webkitTextFillColor', 'caretColor', 'accentColor', 'textShadow', 'cursor', 'pointerEvents', 'userSelect', 'rTL', 'rTR', 'rBR', 'rBL', 'backgroundImage', 'backgroundSize',
  'backgroundPositionX', 'backgroundPositionY', 'backgroundRepeat', 'backgroundClip', 'backgroundOrigin', 'backgroundAttachment', 'maskSize', 'maskPositionX', 'maskPositionY', 'maskRepeat', 'maskOrigin', 'maskClip', 'maskComposite', 'backfaceVisibility',
  'scrollMarginTop', 'scrollMarginRight', 'scrollMarginBottom', 'scrollMarginLeft', 'scrollPaddingTop', 'scrollPaddingRight', 'scrollPaddingBottom', 'scrollPaddingLeft', 'objectPosition', 'fillRule', 'strokeLinecap', 'strokeLinejoin',
  'strokeDasharray', 'strokeMiterlimit', 'colorScheme', 'touchAction', 'scrollBehavior', 'overscrollBehavior', 'resize',
  'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'transitionDelay', 'animationName', 'animationDuration', 'animationTimingFunction', 'animationDelay',
  'animationIterationCount', 'animationDirection', 'animationFillMode', 'animationPlayState', 'textRendering', 'vars', 'specifiedKeys']);
/** Paint-time properties that can create a stacking context or change scrollable overflow. */
const SC_ONLY = new Set(['opacity', 'transform', 'translate', 'rotate', 'scale', 'transformOrigin', 'filter', 'backdropFilter', 'clipPath', 'maskImage', 'mixBlendMode', 'isolation', 'zIndex']);

/** Equal as JSON.stringify sees them (the comparison styleDiff always made), without building the strings. */
function jsonEq(x: unknown, y: unknown): boolean {
  if (x === y) return true;
  if (typeof x !== 'object' || typeof y !== 'object' || !x || !y) return false;
  if (Array.isArray(x) || Array.isArray(y)) {
    if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) if (!jsonEq(x[i] ?? null, y[i] ?? null)) return false;
    return true;
  }
  const xr = x as Record<string, unknown>, yr = y as Record<string, unknown>;
  const kx = Object.keys(xr).filter(k => xr[k] !== undefined && typeof xr[k] !== 'function');
  const ky = Object.keys(yr).filter(k => yr[k] !== undefined && typeof yr[k] !== 'function');
  if (kx.length !== ky.length) return false;
  for (let i = 0; i < kx.length; i++) if (kx[i] !== ky[i] || !jsonEq(xr[kx[i]], yr[kx[i]])) return false;
  return true;
}
const scLevel = (k: string, x: unknown, y: unknown, a: ComputedStyle, b: ComputedStyle): number => {
  // a transform moves the containing block of fixed/absolute descendants: only a change between two non-none values is paint-time
  if ((k === 'transform' || k === 'translate' || k === 'rotate' || k === 'scale' || k === 'filter') && (x === 'none') !== (y === 'none')) return 3;
  if (k === 'zIndex' && a.position === 'static' && b.position === 'static' && a.display !== 'flex' && a.display !== 'grid') return 1;
  return 2;
};
let STYLE_KEYS: string[] | null = null;
/** 0 identical, 1 paint only, 2 stacking/overflow only, 3 layout. */
function styleDiffLoop(a: ComputedStyle, b: ComputedStyle): number {
  const ar = a as unknown as Record<string, unknown>, br = b as unknown as Record<string, unknown>;
  let lv = 0;
  const keys = STYLE_KEYS!;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const x = ar[k], y = br[k];
    if (x === y || jsonEq(x, y)) continue;
    if (PAINT_ONLY.has(k)) { if (lv < 1) lv = 1; continue; }
    if (SC_ONLY.has(k)) { const l = scLevel(k, x, y, a, b); if (l === 3) return 3; if (l > lv) lv = l; continue; }
    return 3;
  }
  return lv;
}
/** styleDiff compiled for the ComputedStyle shape: one direct property read per key (the loop's keyed reads go megamorphic
 * and were the most expensive part of restyling a large subtree). */
let diffImpl: ((a: ComputedStyle, b: ComputedStyle) => number) | null = null;
function styleDiff(a: ComputedStyle, b: ComputedStyle): number {
  if (!diffImpl) {
    STYLE_KEYS = Object.keys(new (b.constructor as new () => ComputedStyle)());
    diffImpl = styleDiffLoop;
    try {
      const body = ['let lv = 0, x, y;'];
      for (const k of STYLE_KEYS) {
        if (!/^[A-Za-z_$][\w$]*$/.test(k)) throw new Error(k);
        const what = PAINT_ONLY.has(k) ? 'if (lv < 1) lv = 1;' : SC_ONLY.has(k) ? `{ const l = sc(${JSON.stringify(k)}, x, y, a, b); if (l === 3) return 3; if (l > lv) lv = l; }` : 'return 3;';
        body.push(`x = a.${k}; y = b.${k}; if (x !== y && !eq(x, y)) ${what}`);
      }
      body.push('return lv;');
      const make = new Function('eq', 'sc', `return function styleDiff(a, b) {\n${body.join('\n')}\n};`) as (eq: typeof jsonEq, sc: typeof scLevel) => (a: ComputedStyle, b: ComputedStyle) => number;
      diffImpl = make(jsonEq, scLevel);
    } catch { /* no code generation allowed (CSP): the loop */ }
  }
  return diffImpl(a, b);
}

const isStyleEl = (n: CNode | null) => !!n && n.nodeType === ELEMENT_NODE && (n as CElement).localName === 'style' && !(n as CElement).isSvg;
/** Whether `node` is, is inside or holds a <style> element (a text node: one inside a <style>). */
function holdsStyleEl(node: CNode): boolean {
  if (node.nodeType === TEXT_NODE) return isStyleEl(node.parentNode);
  if (node.nodeType !== ELEMENT_NODE) { for (const c of node.childNodes) if (holdsStyleEl(c)) return true; return false; }
  if (isStyleEl(node)) return true;
  for (const c of node.childNodes) if (c.nodeType === ELEMENT_NODE && holdsStyleEl(c)) return true;
  return false;
}

interface Spans { y: Float64Array; via: Int32Array; of: Box[] }

/** Everything below has to be matched again (a selector made it depend on this element). */
type Deep = CElement & { _deepDirty?: boolean };

/** The most elements that may move in layers of their own at once. */
const CROWD = 80;
export class Engine implements Host {
  canvas: HTMLCanvasElement;
  ctx!: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  /** Layers: page tiles, viewport-attached overlays, and the input surface on top. */
  comp!: Compositor;
  /** The element that receives input (and shows the cursor). */
  get surface(): HTMLElement { return this.comp.surface; }
  spacer: HTMLElement;
  styles = new StyleEngine();
  /** Containers of the roots drawn, and whether the page's own content in them is still on screen. */
  private roots = new Map<Element, { el: CElement; covered: boolean }>();
  viewportBox: Box | null = null;
  htmlBox: Box | null = null;
  dpr = 1; vw = 0; vh = 0;
  docW = 0; docH = 0;
  needStyle = true; needLayout = true; needPaint = true;
  sheetsDirty = true;
  frameQueued = false;
  focusEl: CElement | null = null;
  caretOn = true; caretTimer = 0;
  geomEpoch = 1; envEpoch = 0;
  env!: PaintEnv;
  images = new Map<string, { bitmap: CanvasImageSource | null; w: number; h: number; failed: boolean; waiters: CElement[] }>();
  afterLayout: (() => void)[] = [];
  beforePaint: ((t: number) => void)[] = [];
  /** True while frame() runs, up to its paint. */
  inFrame = false;
  animating = false;
  /** CSS animations and transitions: values are written into computed styles each frame. */
  anim: Animator = new Animator({
    styles: null as unknown as StyleEngine,
    vw: 0, vh: 0,
    // called while a frame (or a restyle inside one) runs, so the frame in progress picks the change up
    invalidatePaint: () => { this.geomEpoch++; this.needPaint = true; },
    invalidateLayout: (el: CElement) => { this.markLayout(el); this.needLayout = true; },
    restyledTo: (el: CElement) => this.pointBoxes(el),
    inheritedWritten: (el: CElement) => {
      if (this.styles.ancestors.on || !el.pseudo.before && !el.pseudo.after && !el.childNodes.some(c => c.nodeType === ELEMENT_NODE)) return; // (a restyle goes on to the children itself)
      (el as CElement & { _childDirty?: boolean })._childDirty = true;
      el._sd = true;
      this.flagUp(el);
      this.needStyle = true;
    },
    styleWrittenTo: (el: CElement) => { if (el.box) touchNext(el.box); },
    unpromote: (el: CElement) => this.comp.dropLayer(el),
    fire: (el, type, init) => this.fireEvent(el, type, init),
    now: () => animNow(),
  });
  fireEvent: (el: CElement, type: string, init: Record<string, unknown>) => void = () => {};
  paused = false;
  frameCount = 0;
  layoutCount = 0;
  ready = false;
  /** The engine's own overlays (select popups), painted on top: each returns whether it drew anything. */
  overlays: ((ctx: CanvasRenderingContext2D) => boolean)[] = [];

  constructor(raster: RasterClient | null = null) {
    const view = viewRoot();
    this.canvas = document.createElement('canvas');
    this.styles.equal = (a, b) => styleDiff(a, b) === 0;
    this.setCompositor(raster);
    // gives the page its scrollable size
    this.spacer = document.createElement('div');
    this.spacer.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:0;pointer-events:none;visibility:hidden';
    view.appendChild(this.spacer);
    this.restyleAll();
    setHost(this);
    svgHooks.geometry = (el, what) => this.svgGeometry(el, what);
    svgHooks.totalLength = el => { try { return outlineOf(el).getTotalLength(); } catch { return 0; } };
    svgHooks.pointAt = (el, l) => { try { return outlineOf(el).getPointAtLength(l); } catch { return new DOMPoint(); } };
    selectorHooks.matches = (el, sel) => { const l = parseSelectorList(sel); if (!l) throw new DOMException(`'${sel}' is not a valid selector`, 'SyntaxError'); return matchesList(el, l); };
    selectorHooks.queryAll = (root, sel, first) => qsa(root, sel, first);
    imageHooks.load = el => this.loadImage(el);
    this.initCanvasHooks();
    onFontLoaded(() => { clearTextCaches(); if (fontUnits.used) { this.styles.clearMedia(); this.restyleAll(); } this.comp.rc?.fontsChanged(); this.invalidateLayout(); });
    this.measureViewport();
    window.addEventListener('resize', () => this.resized());
    window.visualViewport?.addEventListener('resize', () => { this.measureViewport(); this.invalidateLayout(); });
    // scrolling the page moves its tiles natively: a frame only paints what came into view (and moved sticky boxes)
    nativeAdd(window, 'scroll', () => { this.geomEpoch++; if (this.offscreen.size) this.wakeOffscreen(); this.schedule(); }, { passive: true });
    // stylesheets added/removed in the real head (lazy route CSS, HMR)
    // (only changes that involve style sheets: titles and meta tags change often)
    const isSheet = (n: Node | null) => !!n && n.nodeType === 1 && ((n as Element).localName === 'style' || ((n as Element).localName === 'link' && /stylesheet/i.test((n as Element).getAttribute('rel') ?? '')));
    new MutationObserver(recs => {
      for (const r of recs) {
        const t = r.target.nodeType === 1 ? r.target : r.target.parentNode;
        if (isSheet(t as Node) || [...r.addedNodes].some(isSheet) || [...r.removedNodes].some(isSheet)) { this.sheetsDirty = true; this.needStyle = true; this.schedule(); return; }
      }
    }).observe(document.head, { childList: true, subtree: true, characterData: true });
    nativeAdd(document, 'load', e => { if ((e.target as Element)?.tagName === 'LINK' && /stylesheet/i.test((e.target as Element).getAttribute('rel') ?? '')) { this.sheetsDirty = true; this.needStyle = true; this.schedule(); } }, true);
    this.styles.onMedia = () => this.restyleAll();
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', () => { this.styles.clearMedia(); this.restyleAll(); });
  }

  islands: Islands = new Islands(this);
  get hasIslands() { return this.islands.any; }
  private setCompositor(raster: RasterClient | null) {
    if (!raster) { installFilter(OffscreenCanvasRenderingContext2D.prototype); installFilter(CanvasRenderingContext2D.prototype); }
    const comp = this.comp = new Compositor(this, this.canvas, raster);
    if (raster) {
      raster.onUnlike = () => this.leaveWorker();
      raster.onFailed = () => { this.comp.damageAll(); this.needPaint = true; this.schedule(); };
      raster.onStale = () => { clearTextCaches(); this.styles.clearMedia(); this.restyleAll(); this.invalidateLayout(); };
    }
    // (measuring and hit tests use a real context: with a raster worker the surfaces' contexts only record)
    this.ctx = raster ? new OffscreenCanvas(1, 1).getContext('2d')! : comp.segs[0].ctx;
    comp.onLayerEnd = el => { this.anim.finishPromoted(el); this.schedule(); };
    comp.onLayerLost = el => { this.anim.release(el); this.anim.rejudge(el); this.schedule(); };
  }
  /** The main thread draws from now on: an image another site serves without CORS headers cannot be sent to the worker,
   * or the worker has not got the page's fonts. */
  /** The text that made it so, if it was text (for tests). */
  unlike: unknown = null;
  private leaveWorker() {
    const old = this.comp;
    if (!old.rc) return;
    this.unlike = old.rc.unlike;
    for (const el of [...old.layers.keys()]) { old.dropLayer(el); this.anim.release(el); this.anim.rejudge(el); }
    const cursor = old.surface.style.cursor;
    this.setCompositor(null);
    this.surface.style.cursor = cursor;
    old.dispose();
    this.onNewSurface?.();
    this.paintAll = true; this.needPaint = true; this.damager.primed = false;
    this.schedule();
  }
  onNewSurface?: () => void;

  // ---------------- roots ----------------
  addRoot(container: Element) { this.roots.set(container, { el: twinFor(container), covered: false }); }
  removeRoot(container: Element) { this.roots.delete(container); this.paintAll = true; this.schedule(); }
  private hasContent() { for (const r of this.roots.values()) if (r.el.childNodes.length) return true; return false; }
  /** The page's own content in the containers (a loading message) goes once what replaces it is on screen. */
  private cover() {
    for (const [real, r] of this.roots) {
      if (r.covered || !r.el.childNodes.length) continue;
      r.covered = true;
      this.comp.later(() => { if (this.roots.has(real)) hideContainer(real); });
    }
  }
  /** Fonts the first frame waited for. */
  private fontsWaited = false;
  private waitForFonts(): boolean {
    if (this.fontsWaited) return false;
    const p = fontsLoading(), max = options.fontTimeout ?? 300;
    if (!p || max <= 0) { this.fontsWaited = true; return false; }
    if (!this.fontWait) this.fontWait = Promise.race([p, new Promise<void>(res => setTimeout(res, max))]).then(() => { this.fontsWaited = true; this.schedule(); });
    return true;
  }
  private fontWait: Promise<void> | null = null;

  cursor = 'auto';

  private resized() {
    this.measureViewport(); this.needStyle = true; this.invalidateLayout();
    for (const el of this.sourced) if (el.isConnected) this.loadImage(el); else this.sourced.delete(el);
  }
  private winW = innerWidth; private winH = innerHeight;
  measureViewport() {
    this.winW = innerWidth; this.winH = innerHeight;
    measureViewport(() => this.resized());
    this.vw = viewport.w;
    this.vh = viewport.fixedH;
    const was = this.dpr;
    this.dpr = window.devicePixelRatio || 1;
    // (text and borders are placed on device pixels)
    if (this.dpr !== was) { clearTextCaches(); this.styles.clearMedia(); if (cdoc.documentElement.computed) { this.restyleAll(); this.invalidateLayout(); } }
    // (the compositor sizes its canvases when it paints)
    if (this.styles.setViewport(innerWidth, innerHeight, viewport.key) && cdoc.documentElement.computed) this.restyleAll();
    this.geomEpoch++;
  }

  // ---------------- <canvas> elements in the app ----------------
  /** App <canvas> elements with a context: each is backed by a real offscreen canvas, copied in at paint. */
  liveCanvases = new Set<CElement>();
  canvasDirty = false;
  private initCanvasHooks() {
    type RC = CElement & { _real?: HTMLCanvasElement };
    const backing = (el: RC) => {
      if (!el._real) { const c = document.createElement('canvas'); c.width = el.width; c.height = el.height; el._real = c; }
      return el._real;
    };
    canvasHooks.resize = (el: RC) => {
      const r = el._real;
      if (!r) return;
      if (r.width !== el.width) r.width = el.width;
      if (r.height !== el.height) r.height = el.height;
      this.markCanvas(el);
    };
    canvasHooks.toDataURL = (el, type, q) => backing(el).toDataURL(type, q);
    const GL = ['clear', 'drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements', 'blitFramebuffer'];
    const C2D = ['clearRect', 'fillRect', 'strokeRect', 'fill', 'stroke', 'fillText', 'strokeText', 'drawImage', 'putImageData', 'reset'];
    canvasHooks.getContext = (el: RC, kind, opts) => {
      const real = backing(el);
      if (!twins.has(real)) twins.set(real, el);
      return real.getContext(kind, opts as CanvasRenderingContext2DSettings | undefined);
    };
    // a canvas that the app or a library made itself, put into the drawn tree
    canvasHooks.adopt = (el: RC, real) => {
      el._real = real; twins.set(real, el);
      const c = contexts.get(real);
      if (c) watch(el, c);
    };
    const twins = new WeakMap<HTMLCanvasElement, RC>(), contexts = new WeakMap<HTMLCanvasElement, Record<string, unknown>>();
    const watch = (el: RC, ctx: Record<string, unknown>) => {
      this.markCanvas(el);
      if (Object.hasOwn(ctx, '__recanvas')) return;
      Object.defineProperty(ctx, '__recanvas', { value: true });
      // every drawing call marks the element for a repaint of its region
      for (const n of 'drawArrays' in ctx ? GL : C2D) {
        const f = ctx[n];
        if (typeof f !== 'function') continue;
        ctx[n] = (...args: unknown[]) => { this.markCanvas(el); return (f as (...a: unknown[]) => unknown).apply(ctx, args); };
      }
    };
    const P = HTMLCanvasElement.prototype, get = P.getContext as (this: HTMLCanvasElement, kind: string, opts?: unknown) => unknown;
    P.getContext = function (this: HTMLCanvasElement, kind: string, opts?: unknown) {
      // the page's canvas copies the bitmap in a later frame than the app drew it, so WebGL keeps its buffer
      const ctx = get.call(this, kind, /webgl/.test(kind) ? { ...(opts as object | undefined), preserveDrawingBuffer: true } : opts) as Record<string, unknown> | null;
      if (ctx && kind !== 'bitmaprenderer') { contexts.set(this, ctx); const el = twins.get(this); if (el) watch(el, ctx); }
      return ctx;
    } as typeof P.getContext;
  }
  markCanvas(el: CElement) {
    this.liveCanvases.add(el);
    if (this.canvasDirty) return;
    this.canvasDirty = true;
    this.schedule();
  }
  /** Device rectangle of the live canvases' boxes (dropping ones no longer in the document), or null when one cannot be bounded. */
  private canvasRect(): [number, number, number, number] | null {
    let u: [number, number, number, number] | null = null;
    for (const el of this.liveCanvases) {
      if (!el.isConnected) { this.liveCanvases.delete(el); continue; }
      if (!el.box) continue;
      // the element's border box on screen (a canvas paints nothing outside it), widened to whole device pixels
      const q = el.getBoundingClientRect(), d = this.dpr;
      if (q.width <= 0 || q.height <= 0) continue;
      const r = [Math.floor(q.left * d) - 1, Math.floor(q.top * d) - 1, Math.ceil(q.width * d) + 3, Math.ceil(q.height * d) + 3];
      if (!u) u = [r[0], r[1], r[0] + r[2], r[1] + r[3]];
      else { u[0] = Math.min(u[0], r[0]); u[1] = Math.min(u[1], r[1]); u[2] = Math.max(u[2], r[0] + r[2]); u[3] = Math.max(u[3], r[1] + r[3]); }
    }
    return u ? [u[0], u[1], u[2] - u[0], u[3] - u[1]] : [0, 0, 0, 0];
  }

  // ---------------- invalidation ----------------
  schedule() {
    if (this.frameQueued || this.paused) return;
    this.frameQueued = true;
    const go = (t: number) => { this.frameQueued = false; this.frame(t); };
    // the very first frame reads all the style sheets: it lets the app start loading its page and data first
    if (!this.htmlBox && this.ready) {
      const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(() => go(performance.now()), { timeout: 400 }); else setTimeout(() => go(performance.now()), 80);
      return;
    }
    raf(go);
  }
  animQueued = false;
  /** A frame for running animations, on the document timeline (see animFrame). */
  scheduleAnim() {
    if (this.animQueued || this.paused) return;
    this.animQueued = true;
    animFrame(() => { this.animQueued = false; if (this.anim.active) this.frame(animNow()); });
  }
  restyleAll() { this.markSubtree(cdoc.documentElement); this.needStyle = true; this.schedule(); }
  markSubtree(n: CNode) { if (n.nodeType === ELEMENT_NODE) { this.flagUp(n as CElement); this.markBelow(n as CElement); } }
  private markBelow(el: CElement) { el.styleDirty = true; for (const c of el.childNodes) if (c.nodeType === ELEMENT_NODE) { el._sd = true; this.markBelow(c as CElement); } }
  /** The restyle walk has to come by `el`. */
  private flagUp(el: CElement) { for (let p = el.parentNode; p && !p._sd; p = p.parentNode) p._sd = true; }
  invalidateStyle(node: CNode, subtree: boolean) {
    if (node.nodeType === ELEMENT_NODE) {
      const el = node as CElement;
      el.styleDirty = true;
      this.flagUp(el);
      if (subtree) (el as Deep)._deepDirty = true;
    } else this.needLayout = true;
    // whether layout must run is decided by restyle(), from what actually changed
    this.needStyle = true; this.schedule();
  }
  /** A hover/active/focus change on `el`: restyle it, and its descendants or siblings only when a selector needs it. */
  invalidateState(el: CElement) {
    const r = this.styles.deps.stateReach(el);
    this.invalidateStyle(el, r === 1);
    if (r === 2 && el.parentNode && el.parentNode.nodeType === ELEMENT_NODE) this.invalidateStyle(el.parentNode, true);
  }
  /** A form control's value, checkedness or the like changed. */
  invalidateForm(el: CElement) {
    mirrorHooks.mark?.(el, 1);
    const d = this.styles.deps, r = d.formReach();
    if (r === 3) { this.restyleAll(); return; }
    this.invalidateStyle(el, r === 1);
    if (r === 2 && el.parentNode?.nodeType === ELEMENT_NODE) this.invalidateStyle(el.parentNode, true);
    if (d.validity) for (let p = el.parentNode; p; p = p.parentNode) if (p.localName === 'form' || p.localName === 'fieldset') this.invalidateStyle(p, r > 0);
  }
  attrInvalidate(el: CElement, name: string, oldV: string | null, newV: string | null) {
    if (!el.parentNode && !el.computed) return; // (being created: it is styled when it joins the document)
    if (!STYLE_ONLY_ATTR.has(name) && !name.startsWith('data-') && !name.startsWith('aria-')) this.invalidateLayout(el);
    else if (this.readsAttr(el)) this.invalidateLayout(el);
    const r = this.styles.deps.attrReach(name, oldV, newV);
    if (r === 3) { this.restyleAll(); return; }
    this.invalidateStyle(el, r === 1);
    if (r === 2 && el.parentNode && el.parentNode.nodeType === ELEMENT_NODE) this.invalidateStyle(el.parentNode, true);
  }
  /** Generated content that shows an attribute (content: attr(x)) changes with any attribute. */
  private readsAttr(el: CElement) {
    const b = el.pseudo.before, a = el.pseudo.after;
    return !!((b && b.content.includes('attr(')) || (a && a.content.includes('attr(')));
  }
  /** Children inserted or removed: structural pseudo-classes and sibling combinators of the children may change. */
  childrenChanged(parent: CNode) {
    if (isStyleEl(parent)) this.styleTextsDirty = true;
    this.markLayout(parent);
    // a detached parent is restyled whole when it joins the document (nodeInserted marks its subtree)
    if (!parent.isConnected) return;
    if (parent.nodeType !== ELEMENT_NODE) { this.needStyle = true; this.needLayout = true; this.schedule(); return; }
    const deep = this.styles.deps.structDeep;
    this.invalidateStyle(parent, deep);
    if (this.styles.deps.hasAny) for (let n = parent.parentNode; n && n.nodeType === ELEMENT_NODE; n = n.parentNode) (n as CElement).styleDirty = true;
    if (!deep) for (const c of parent.childNodes) if (c.nodeType === ELEMENT_NODE) { (c as CElement).styleDirty = true; (parent as CElement)._sd = true; }
  }
  /** Layout must run again. With a node, only that node's box (and its ancestors') is rebuilt; without, everything is. */
  invalidateLayout(node?: CNode) {
    if (node) this.markLayout(node); else this.fullBuild = true;
    if (!node || (node.nodeType === TEXT_NODE && isStyleEl(node.parentNode))) this.styleTextsDirty = true;
    this.needLayout = true; this.schedule();
  }
  /** A layout pass is wanted but nothing changed (observers asking for fresh geometry). */
  requestLayout() { this.needLayout = true; this.schedule(); }
  fullBuild = true;
  markLayout(node: CNode) {
    const el = node.nodeType === ELEMENT_NODE ? node as CElement : node.parentNode;
    if (!el) return;
    this.ldEls.push(el);
    el._ld = true;
    // (an ancestor marked already has its own ancestors marked)
    for (let p = el.parentNode; p && !p._ldd; p = p.parentNode) p._ldd = true;
  }
  invalidatePaint() { this.needPaint = true; this.paintAll = true; this.schedule(); }
  // ---------------- damage ----------------
  damager = new Damager();
  /** Restyle or layout ran: compare the boxes to find what to repaint. */
  needDiff = false;
  /** Elements marked for layout since the last comparison (their painting may change with nothing else to show it). */
  private ldEls: CElement[] = [];
  requestDiff() { this.needDiff = true; this.schedule(); }
  private diff() {
    this.needDiff = false;
    const hb = this.htmlBox;
    if (!hb) { this.paintAll = true; return; }
    for (const n of this.ldEls) {
      let e: CElement | null = n;
      while (e && !e.box) e = e.parentNode && e.parentNode.nodeType === ELEMENT_NODE ? e.parentNode as CElement : null;
      if (e?.box) this.damager.forced.add(e.box);
    }
    this.ldEls = [];
    const primed = this.damager.primed;
    const comp = this.comp;
    // the canvas background is under everything: when it changes, everything repaints
    const bg = this.bg;
    this.canvasBg();
    if (bg !== this.bg) this.paintAll = true;
    this.damager.run(hb, { doc: (y0, y1) => comp.damageDoc(y0, y1), client: (x0, y0, x1, y1) => comp.damageOv(x0, y0, x1, y1) },
      this.sx, this.sy, this.vh, b => this.stickyOffset(b), this.bgSource);
    if (!primed || this.damager.area > 3) this.paintAll = true;
  }
  /** Only `el`'s painting changed (its ink region is repainted), or everything when it cannot be bounded. */
  damageElement(el: CElement) {
    const b = el.box;
    if (!b || !this.htmlBox) { this.invalidatePaint(); return; }
    this.prepGeom();
    const r = deviceInk(b);
    if (!r) { this.invalidatePaint(); return; }
    const d = this.dpr;
    this.comp.damageClient(r[0] / d, r[1] / d, (r[0] + r[2]) / d, (r[1] + r[3]) / d);
    this.schedule();
  }
  /** Something other than a running animation changed: the next frame repaints everything. */
  paintAll = true;
  /** Device rectangle covering every animated element's ink, or null when one cannot be bounded. */
  private animRect(): [number, number, number, number] | null {
    this.prepGeom();
    let u: [number, number, number, number] | null = null;
    for (const el of this.anim.states.keys()) {
      const b = el.box;
      if (!b || !this.anim.running(el)) continue;
      const r = deviceInk(b);
      if (!r) return null;
      if (r[2] <= 0 || r[3] <= 0) continue;
      if (!u) u = [r[0], r[1], r[0] + r[2], r[1] + r[3]];
      else { u[0] = Math.min(u[0], r[0]); u[1] = Math.min(u[1], r[1]); u[2] = Math.max(u[2], r[0] + r[2]); u[3] = Math.max(u[3], r[1] + r[3]); }
    }
    return u ?? [0, 0, 0, 0];
  }
  /** Geometry of the boxes a running animation's layout change could move: each animated element's ancestors and their children. */
  private animGeometry(): Map<CElement, number[]> {
    const m = new Map<CElement, number[]>();
    const rec = (e: CElement) => { if (m.has(e)) return; const b = e.box; m.set(e, b ? [b.ax, b.ay, b.w, b.h] : []); };
    for (const el of this.anim.states.keys()) {
      if (!this.anim.running(el)) continue;
      for (let a = el.parentNode; a && a.nodeType === ELEMENT_NODE; a = a.parentNode) {
        const ae = a as CElement;
        rec(ae);
        for (const c of ae.childNodes) if (c.nodeType === ELEMENT_NODE && c !== el) rec(c as CElement);
      }
    }
    return m;
  }
  private sameGeometry(m: Map<CElement, number[]>): boolean {
    for (const [e, g] of m) {
      const b = e.box;
      if (!b) { if (g.length) return false; continue; }
      if (!g.length || g[0] !== b.ax || g[1] !== b.ay || g[2] !== b.w || g[3] !== b.h) return false;
    }
    return true;
  }
  /** A <style> element was added, removed or edited: its text is read again at the next restyle. */
  private styleTextsDirty = true;
  nodeInserted(node: CNode) {
    // a tree built while detached (React builds new pages bottom up) is walked once, when it joins the document,
    // not again at every level of its construction
    if (!node.isConnected) { if (node.parentNode) this.markLayout(node.parentNode); return; }
    if (node.nodeType === TEXT_NODE && isStyleEl(node.parentNode)) this.styleTextsDirty = true;
    if (node.nodeType === ELEMENT_NODE) {
      const el = node as CElement;
      this.joined(el);
      this.flagUp(el);
      // siblings may change structural pseudo-classes
      const p = el.parentNode;
      if (p) { const prev = el.previousElementSibling, next = el.nextElementSibling; if (prev) this.markSubtree(prev); if (next) this.markSubtree(next); }
    }
    if (node.parentNode) this.markLayout(node.parentNode);
    this.needStyle = true; this.needLayout = true; this.schedule();
  }
  nodeRemoved(node: CNode) {
    for (const t of topLayer.slice()) if (node.contains(t)) { topLayer.splice(topLayer.indexOf(t), 1); t._topLayer = null; this.markLayout(cdoc.documentElement); }
    if (holdsStyleEl(node)) this.styleTextsDirty = true;
    if (this.focusEl && node.contains(this.focusEl)) { this.focusEl = null; matchState.focus = null; this.onFocusLost?.(); }
    for (const h of [...matchState.hover]) if (node.contains(h)) matchState.hover.delete(h);
    for (const h of [...matchState.active]) if (node.contains(h)) matchState.active.delete(h);
    this.needStyle = true; this.needLayout = true; this.schedule();
  }
  onFocusLost?: () => void;
  /** A dialog or popover joined or left the top layer: its box moves. */
  topLayerChanged(el: CElement) {
    this.invalidateForm(el); this.invalidateStyle(el, true);
    this.invalidateLayout(el); this.markLayout(cdoc.documentElement);
  }

  /** A subtree joined the document: all of it is styled, its images load and its <style> elements count. */
  private joined(el: CElement) {
    el.styleDirty = true;
    if (el.localName === 'img') this.loadImage(el);
    else if (el.localName === 'style' && !el.isSvg) this.styleTextsDirty = true;
    else if (ISLANDS.has(el.localName)) this.islands.add(el);
    const kids = el.childNodes;
    for (let i = 0; i < kids.length; i++) if (kids[i].nodeType === ELEMENT_NODE) { el._sd = true; this.joined(kids[i] as CElement); }
  }

  // ---------------- images ----------------
  /** Pictures that depend on the size of the window. */
  private sourced = new Set<CElement>();
  loadImage(el: CElement) {
    let src = el.getAttribute('src'), x = 1;
    if (hasSources(el)) { const best = pickImage(el); if (best) ({ url: src, x } = best); this.sourced.add(el); }
    if (!src) { el._img = undefined; return; }
    let url: string;
    try { url = new URL(src, location.href).href; } catch { url = src; }
    if (el._img && el._img.src === url && el._img.x === x) return;
    let rec = this.images.get(url);
    const apply = () => {
      el._img = { src: url, x, bitmap: rec!.bitmap, w: rec!.w / x, h: rec!.h / x, failed: rec!.failed };
      this.invalidateLayout(el);
      queueMicrotask(() => this.dispatchSimple(el, rec!.failed ? 'error' : 'load', false));
    };
    el._img = { src: url, x, bitmap: null, w: 0, h: 0, failed: false };
    if (rec) { if (rec.bitmap || rec.failed) apply(); else rec.waiters.push(el); return; }
    rec = { bitmap: null, w: 0, h: 0, failed: false, waiters: [el] };
    this.images.set(url, rec);
    const done = () => { for (const w of rec!.waiters) if (w._img?.src === url) { const x = w._img.x; w._img = { src: url, x, bitmap: rec!.bitmap, w: rec!.w / x, h: rec!.h / x, failed: rec!.failed }; queueMicrotask(() => this.dispatchSimple(w, rec!.failed ? 'error' : 'load', false)); this.markLayout(w); } rec!.waiters = []; this.requestLayout(); };
    this.fetchImage(url, el.getAttribute('crossorigin'), img => {
      if (img) { rec!.bitmap = img; rec!.w = img.naturalWidth; rec!.h = img.naturalHeight; } else rec!.failed = true;
      done();
    });
    void apply;
  }
  imageFor = (url: string): CanvasImageSource | null => {
    let abs: string; try { abs = new URL(url, location.href).href; } catch { abs = url; }
    const r = this.images.get(abs);
    if (r) return r.bitmap;
    const rec = { bitmap: null as CanvasImageSource | null, w: 0, h: 0, failed: false, waiters: [] as CElement[] };
    this.images.set(abs, rec);
    this.fetchImage(abs, null, img => {
      if (img) { rec.bitmap = img; rec.w = img.naturalWidth; rec.h = img.naturalHeight; this.invalidatePaint(); } else rec.failed = true;
    });
    return null;
  };
  /** Load an image (an Image() that is never put into the page). One of another site is asked for with CORS first: only
   * then may it go to the raster worker. */
  private fetchImage(url: string, cors: string | null, then: (img: HTMLImageElement | null) => void) {
    const far = /^https?:/.test(url) && new URL(url).origin !== location.origin;
    const get = (mode: string | null, fail: () => void) => {
      const img = new Image();
      img.decoding = 'async';
      if (mode != null) img.crossOrigin = mode;
      img.onload = () => { if (far && mode == null) this.leaveWorker(); then(img); };
      img.onerror = fail;
      img.src = url;
    };
    if (far && this.comp.rc) get(cors ?? 'anonymous', cors == null ? () => get(null, () => then(null)) : () => then(null));
    else get(cors, () => then(null));
  }

  // simple event dispatch hook (set by events module)
  dispatchSimple: (el: CElement, type: string, bubbles: boolean) => void = () => {};

  // ---------------- styles ----------------
  restyle() {
    if (this.sheetsDirty) {
      this.sheetsDirty = false;
      if (facesChanged()) this.invalidateLayout();
      const ch = this.styles.reloadDocumentSheets();
      if (ch === true) this.markSubtree(cdoc.documentElement);
      else for (const el of this.styles.matching(cdoc.documentElement, ch)) { el.styleDirty = true; this.flagUp(el); }
    }
    if (this.styleTextsDirty) {
      this.styleTextsDirty = false;
      const texts = collectStyleTexts(cdoc.documentElement);
      const inl = this.styles.setInlineStyles(texts);
      if (inl === true) this.markSubtree(cdoc.documentElement);
      else if (inl) for (const el of this.styles.matching(cdoc.documentElement, inl)) { el.styleDirty = true; this.flagUp(el); }
    }
    const html = cdoc.documentElement;
    this.styleLevel = 0; this.restyled = [];
    // the walk keeps the ancestors' classes and ids, so selectors needing one no ancestor has are skipped at once
    const anc = this.styles.ancestors;
    anc.clear(); anc.on = true;
    this.budget = this.wholePage ? Infinity : this.firstElements;
    if (!this.deferred.size) { this.styledTotal = 0; this.stepAt = this.firstElements; }
    try { this.styleEl(html, null, null, false); } finally { anc.on = false; anc.clear(); this.budget = Infinity; }
    this.needStyle = false;
    this.restyled_();
  }
  /** What follows from the styles just computed. */
  private restyled_() {
    if (this.styledCount) { this.styledCount = 0; this.needDiff = true; }
    // styles changed in place (inherited visibility) are not seen by comparing style objects
    for (const el of this.restyled) if (el.box) this.damager.forced.add(el.box);
    if (this.styleLevel >= 3 || !this.htmlBox) this.needLayout = true;
    // boxes of paint-only changes are patched even when layout runs, so a reused subtree never holds a stale style
    if (this.restyled.length && this.htmlBox) this.patchStyles(this.needLayout ? 1 : this.styleLevel);
    this.restyled = [];
  }
  styledCount = 0;
  /** Largest change kind seen during this restyle: 0 none, 1 paint only, 2 stacking/overflow, 3 layout. */
  private styleLevel = 0;
  private restyled: CElement[] = [];
  /** Point existing boxes at fresh styles after a change that cannot move anything. */
  private patchStyles(level: number) {
    bumpPass();
    for (const el of this.restyled) {
      const b = el.box;
      const cs = el.computed!;
      if (!b) { if (cs.display === 'contents') { this.markLayout(el); this.needLayout = true; } continue; }
      touch(b);
      if (b.edges || b.inner === 'row' || b.inner === 'row-group' || b.inner === 'table') cellRestyled();
      const mark = (k: Box) => { k.chg = passGen; if (k.anonymous || k.pseudo) for (const t of k.children) mark(t); };
      for (const k of b.children) mark(k);
      this.pointBoxes(el);
    }
    if (level >= 2 && this.htmlBox && !this.needLayout) {
      this.stickyList = [];
      this.finishBoxes(this.htmlBox);
      this.stackGen++;
      this.comp.stickies = this.stickyList;
      const ext = this.extents(this.htmlBox, true);
      const docW = Math.max(this.vw, Math.round(ext.r)), docH = Math.max(this.vh, Math.round(ext.b));
      if (docW !== this.docW || docH !== this.docH) { this.needLayout = true; return; }
    }
    this.geomEpoch++;
  }
  /** Point an element's boxes at its style objects. */
  private pointBoxes(el: CElement) {
    const b = el.box, cs = el.computed;
    if (!b || !cs) return;
    {
      b.style = cs;
      const fix = (k: Box) => {
        if (k.inner === 'text' && k.node && k.node.parentNode === el) k.style = cs;
        else if (k.pseudo && k.el === null && k.node === el) {
          const ps = k.pseudo === 'marker' ? el.pseudo.marker : k.pseudo === 'before' ? el.pseudo.before : el.pseudo.after;
          if (ps) { k.style = ps; for (const t of k.children) if (t.inner === 'text') t.style = ps; else if (t.anonymous) { t.style = anonStyle(ps, t.style.display); for (const u of t.children) if (u.inner === 'text') u.style = ps; } }
        } else if (k.anonymous) { k.style = anonStyle(cs, k.style.display); for (const t of k.children) fix(t); }
      };
      for (const k of b.children) fix(k);
      if (b.marker) { const ms = el.pseudo.marker; if (ms) b.marker.style = ms; }
      // text inside display:contents children keeps pointing at that child's style; nothing to do here
    }
  }

  private styleEl(el: CElement, parent: ComputedStyle | null, parentDisplay: string | null, force: boolean, indep: (keyof ComputedStyle)[] | null = null) {
    const prev = el.computed;
    const dirty = force || el.styleDirty || !prev;
    // children are restyled when a selector made them depend on this element, or when what they inherit changed
    const deep = !!(el as Deep)._deepDirty;
    let forceKids = deep || !!(el as CElement & { _childDirty?: boolean })._childDirty;
    // independent inherited properties the parent changed, passed on to the children without a cascade
    let kidIndep: (keyof ComputedStyle)[] | null = null;
    if (!dirty && indep && parent) kidIndep = this.inheritIndependent(el, parent, indep);
    if (dirty) {
      const pp = prev ? [el.pseudo.before, el.pseudo.after, el.pseudo.marker, el.pseudo.placeholder] : null;
      if (!prev) { this.budget--; this.styledTotal++; }
      let cs = this.styles.compute(el, parent, null, parentDisplay, prev ?? null)!;
      if (el === cdoc.documentElement) this.styles.rootFontSize = cs.fontSize;
      el.computed = cs;
      el.styleDirty = false;
      if (cs.containerType !== 'normal') this.containers.add(el);
      if (cs.animationName !== 'none' || cs.transitionDuration !== '0s' || this.anim.states.has(el)) {
        const h = this.anim.host; h.styles = this.styles; h.vw = this.vw; h.vh = this.vh;
        this.anim.onStyle(el, prev ?? null, cs, parent);
        cs = el.computed!;
        if (this.anim.active) this.scheduleAnim();
      }
      if (!el.isSvg) {
        el.pseudo.before = this.styles.compute(el, cs, 'before', cs.display, pp?.[0] ?? null);
        el.pseudo.after = this.styles.compute(el, cs, 'after', cs.display, pp?.[1] ?? null);
        el.pseudo.marker = cs.display === 'list-item' ? (this.styles.compute(el, cs, 'marker', cs.display, pp?.[2] ?? null) ?? this.defaultMarker(cs)) : null;
        el.pseudo.placeholder = (el.localName === 'input' || el.localName === 'textarea') ? this.styles.compute(el, cs, 'placeholder', cs.display, pp?.[3] ?? null) : null;
        if (el._topLayer || el.pseudo.backdrop) {
          const was = el.pseudo.backdrop ?? null, now = el._topLayer ? this.styles.compute(el, cs, 'backdrop', cs.display, was) : null;
          el.pseudo.backdrop = now;
          if (was !== now && (!was || !now || styleDiff(was, now) > 0)) { this.styleLevel = 3; this.markLayout(cdoc.documentElement); }
        }
        (el as CElement & { _phStyle?: ComputedStyle | null })._phStyle = el.pseudo.placeholder ?? null;
      }
      this.styledCount++;
      if (mirrorHooks.mark && (prev ? prev.display !== cs.display || prev.visibility !== cs.visibility : true)) mirrorHooks.mark(el, 1);
      {
        let lv: number = prev ? (prev === cs ? 0 : styleDiff(prev, cs)) : 3;
        if (pp && lv < 3) {
          const np = [el.pseudo.before, el.pseudo.after, el.pseudo.marker, el.pseudo.placeholder];
          for (let i = 0; i < 4 && lv < 3; i++) {
            const a = pp[i], b = np[i];
            if (!a && !b) continue;
            lv = !a || !b ? 3 : a === b ? lv : Math.max(lv, styleDiff(a, b));
          }
        }
        if (lv > this.styleLevel) this.styleLevel = lv;
        if (lv >= 3) this.markLayout(el);
        else if (lv > 0) this.restyled.push(el);
      }
    }
    else if (forceKids && !el.isSvg && (el.pseudo.before || el.pseudo.after)) {
      // (an animated value was written: see inheritedWritten)
      const cs = el.computed!, p = el.pseudo;
      const a = p.before && this.styles.compute(el, cs, 'before', cs.display, p.before), b = p.after && this.styles.compute(el, cs, 'after', cs.display, p.after);
      const lv = Math.max(a && p.before && a !== p.before ? styleDiff(p.before, a) : 0, b && p.after && b !== p.after ? styleDiff(p.after, b) : 0);
      if (a) p.before = a;
      if (b) p.after = b;
      if (lv > this.styleLevel) this.styleLevel = lv;
      if (lv >= 3) this.markLayout(el); else if (lv > 0) this.restyled.push(el);
    }
    (el as CElement & { _childDirty?: boolean })._childDirty = false;
    if (deep) { (el as Deep)._deepDirty = false; for (const c of el.childNodes) if (c.nodeType === ELEMENT_NODE) (c as Deep)._deepDirty = true; }
    const cs = el.computed!;
    if (dirty && !forceKids) {
      const ch = prev ? (prev === cs ? false : inheritedChange(prev, cs)) : true;
      if (ch === true || (el === cdoc.documentElement && prev!.fontSize !== cs.fontSize)) forceKids = true;
      else if (ch) kidIndep = ch;
    }
    const below = el._sd;
    el._sd = false;
    if (!below && !forceKids && !kidIndep && (!dirty || cs.display === 'none')) return;
    const kids = el.childNodes;
    let any = false;
    for (let i = 0; i < kids.length && !any; i++) any = kids[i].nodeType === ELEMENT_NODE;
    if (!any) return;
    const anc = this.styles.ancestors;
    anc.push(el);
    const defers = this.budget !== Infinity && this.mayDefer(el, cs);
    for (let i = 0; i < kids.length; i++) {
      const c = kids[i];
      if (c.nodeType !== ELEMENT_NODE) continue;
      const ce = c as CElement;
      if (el._from) { if (el._from === c) { if (forceKids) this.dropTail(el, cs, i); else this.keepTail(el, cs, i, kidIndep); break; } if (el._from.parentNode !== el) { el._from = null; this.deferred.delete(el); } }
      if (defers && this.budget <= 0 && !ce.computed && this.defer(el, cs, i)) { this.keepTail(el, cs, i, kidIndep); break; }
      const f = forceKids || (dirty && !!ce.computed && explicitInherit.has(ce.computed));
      this.styleEl(ce, cs, cs.display, f, f ? null : kidIndep);
    }
    anc.pop();
  }

  // ---------------- new content in steps ----------------
  // A new page is styled and laid out from the top until it fills the screen (and a little below it), and shown; the
  // rest follows in short steps, in document order, as a browser lays out a page it is still receiving. Only the later
  // children of block, column and grid containers wait: nothing on screen depends on them. Anything that asks for the
  // geometry of what waits, or of what comes after it, gets all of it first (see settle).
  /** Containers whose children from `_from` on are not styled yet. */
  deferred = new Set<CElement>();
  /** New elements this restyle may still style before containers start to defer. */
  private budget = Infinity;
  /** Can the later children of `el` wait without moving anything before them? */
  private mayDefer(el: CElement, cs: ComputedStyle): boolean {
    if (el.isSvg || el.childNodes.length < 2 || el === cdoc.documentElement) return false;
    switch (cs.display) {
      case 'block': case 'flow-root': case 'list-item': break;
      case 'flex': case 'inline-flex': if (cs.flexDirection !== 'column' || cs.flexWrap !== 'nowrap' || !/^(normal|flex-start|start|stretch)$/.test(cs.justifyContent)) return false; break;
      case 'grid': if (!/^(normal|start|flex-start|stretch)$/.test(cs.alignContent) || cs.gridTemplateRows !== 'none' && cs.gridTemplateRows !== 'auto') return false; break;
      default: return false;
    }
    return true;
  }
  /** Leave the children of `el` from the `i`-th on for later. Those out of the flow (a fixed bar after a long page) are
   * styled at once. False: they cannot wait. */
  private defer(el: CElement, cs: ComputedStyle, i: number): boolean {
    const kids = el.childNodes, seen = new Set<string>();
    // (a few elements are not worth a step of their own)
    let rest = 0;
    const count = (n: CNode) => { for (const c of n.childNodes) if (c.nodeType === ELEMENT_NODE && ++rest < 40) count(c); };
    for (let j = i; j < kids.length && rest < 40; j++) if (kids[j].nodeType === ELEMENT_NODE) { rest++; count(kids[j]); }
    if (rest < 40) return false;
    const key = (k: CElement) => k.localName + '|' + (k.attrs.get('class') ?? '') + '|' + (k.inlineStyle.get('position') ?? '') + (k.inlineStyle.get('float') ?? '');
    // (not in the middle of a line: the last thing before it is a block, and no loose text comes after it)
    let near = true;
    for (let j = kids.length - 1; j >= 0; j--) {
      const k = kids[j];
      if (k.nodeType === TEXT_NODE && (j >= i || near) && /\S/.test((k as CText).data)) return false;
      if (j >= i || k.nodeType !== ELEMENT_NODE) continue;
      const c = (k as CElement).computed;
      if (c && c.display !== 'none' && c.position !== 'absolute' && c.position !== 'fixed' && c.position !== 'sticky' && c.float === 'none') {
        if (near && c.display.startsWith('inline')) return false;
        near = false;
        seen.add(key(k as CElement));
      }
    }
    el._from = kids[i];
    this.deferred.add(el);
    const b = this.budget;
    for (let j = i; j < kids.length; j++) {
      const k = kids[j] as CElement;
      if (k.nodeType !== ELEMENT_NODE || k.computed) continue;
      const id = key(k);
      if (seen.has(id)) continue;
      const c = this.styles.compute(k, cs, null, cs.display, null)!;
      if (c.position === 'fixed' || c.position === 'absolute' || c.position === 'sticky' || c.float !== 'none') { this.budget = EARLY_ELEMENTS; this.styleEl(k, cs, cs.display, false); }
      else seen.add(id);
    }
    this.budget = b;
    return true;
  }
  /** Children styled early inside a tail that waits are restyled with their parent. */
  private dropTail(el: CElement, cs: ComputedStyle, i: number) {
    for (let j = i; j < el.childNodes.length; j++) { const k = el.childNodes[j] as CElement; if (k.nodeType === ELEMENT_NODE && k.computed) this.styleEl(k, cs, cs.display, true); }
  }
  /** Those that changed since are restyled now, while the rest of the tail goes on waiting. */
  private keepTail(el: CElement, cs: ComputedStyle, i: number, indep: (keyof ComputedStyle)[] | null) {
    for (let j = i; j < el.childNodes.length; j++) { const k = el.childNodes[j] as CElement; if (k.nodeType === ELEMENT_NODE && k.computed && (k.styleDirty || k._sd || indep)) this.styleEl(k, cs, cs.display, false, indep); }
  }
  /** Style about `n` more elements of what `el` left for later. (Its box is not marked for layout.) */
  private resume(el: CElement, n: number) {
    const from = el._from;
    this.deferred.delete(el);
    el._from = null;
    const cs = el.computed;
    if (!cs || !el.isConnected || !from || from.parentNode !== el) { if (el.isConnected) { this.markSubtree(el); this.needStyle = true; } return; }
    const anc = this.styles.ancestors, up: CElement[] = [];
    for (let p: CElement | null = el; p && p.nodeType === ELEMENT_NODE; p = p.parentNode) up.push(p);
    anc.clear(); anc.on = true;
    for (let k = up.length - 1; k >= 0; k--) anc.push(up[k]);
    this.styleLevel = 0;
    this.budget = n;
    try {
      const kids = el.childNodes, defers = this.mayDefer(el, cs), start = kids.indexOf(from);
      for (let i = start; i < kids.length; i++) {
        const c = kids[i] as CElement;
        if (c.nodeType !== ELEMENT_NODE) continue;
        // (its children were looked at when it first stopped; only the last few are not left for another step)
        if (defers && this.budget <= 0 && !c.computed && i > start && kids.length - i > 4) { el._from = c; this.deferred.add(el); break; }
        if (!c.computed || c.styleDirty) this.styleEl(c, cs, cs.display, false);
      }
    } finally { anc.on = false; anc.clear(); this.budget = Infinity; }
    this.styleLevel = 3;
    this.restyled_();
  }
  /** How far down (layout coordinates) a container is laid out, and how far it has to be for the screen to be full. */
  private short(el: CElement): number {
    const b = el.box;
    if (!b) return 0;
    let y = b.ay;
    const kids = el.childNodes, end = el._from ? kids.indexOf(el._from) : kids.length;
    const grid = b.inner === 'grid';
    for (let i = end - 1; i >= 0; i--) { const k = kids[i].box; if (k && k.gen <= b.gen && kids[i].nodeType === ELEMENT_NODE && !k.isPositioned) { y = grid ? k.ay : k.ay + k.h; break; } }
    let limit = this.sy + this.vh + BELOW;
    for (let p: Box | null = b; p && p.parent; p = p.parent) {
      const o = p.style.overflowY;
      if ((o === 'auto' || o === 'scroll') && p.parent.parent && p.el) {
        const inner = p.ay + p.h + p.el.scrollY_ + BELOW;
        // (one as tall as what it holds grows with it: what is above it bounds it)
        if (!p.el.scrollY_ && p.style.height === 'auto' && p.style.maxHeight === 'none') { limit = Math.min(limit, inner); continue; }
        limit = inner;
        break;
      }
      if (o !== 'visible' && (p.style.height !== 'auto' || p.style.maxHeight !== 'none')) limit = Math.min(limit, p.ay + p.h + BELOW);
      if (p.style.position === 'fixed' && p.fixedRoot) { limit = this.vh + BELOW; break; }
    }
    return Math.max(0, limit - y);
  }
  /** The next container to go on with: the innermost ones first, as they come before what follows them. */
  private nextDeferred(only: ((el: CElement) => boolean) | null): CElement | null {
    let best: CElement | null = null;
    for (const d of this.deferred) {
      if (!d.isConnected) { this.deferred.delete(d); d._from = null; continue; }
      if (only && !only(d)) continue;
      if (!best || best.contains(d) || (!d.contains(best) && best.compareDocumentPosition(d) === 2)) best = d;
    }
    return best;
  }
  /** Go on until the screen is full. */
  private fill() {
    const had = this.styledTotal;
    this.fillScreen();
    // (how many elements a screen of this page takes: the next page starts with about that many)
    if (this.styledTotal > had) this.firstElements = Math.min(600, Math.max(FIRST_ELEMENTS, Math.round((this.firstElements + this.styledTotal) / 2)));
  }
  private firstElements = 420;
  private fillScreen() {
    for (let n = STEP_ELEMENTS; this.deferred.size; n *= 1.5) {
      // (several containers may have to go on: about `n` elements are styled before the next look at where they end)
      const upTo = this.styledTotal + n;
      let any = false;
      for (let d; this.styledTotal < upTo && (d = this.nextDeferred(e => this.short(e) > 0));) {
        this.resume(d, upTo - this.styledTotal);
        this.markLayout(d);
        any = true;
        if (this.needStyle) this.restyle();
      }
      if (!any) return;
      this.layout(); this.needDiff = true;
    }
  }
  private wholePage = false;
  /** Style and lay out everything. */
  complete() {
    this.wholePage = true;
    try { this.ensureLayout(); } finally { this.wholePage = false; }
    if (!this.deferred.size && !this.stepped.size) return;
    while (this.deferred.size) { const d = this.nextDeferred(null); if (!d) break; this.resume(d, Infinity); this.markLayout(d); if (this.needStyle) this.restyle(); }
    this.layout(); this.needDiff = true;
    this.schedule();
  }
  /** Bring `el`'s geometry up to date: what is laid out so far will do unless it (or its size) depends on what waits. */
  settle(el: CElement | null) {
    this.ensureLayout();
    if (!this.deferred.size && !this.stepped.size) return;
    if (el && el !== cdoc.documentElement && el !== cdoc.body && !this.waits(el)) return;
    this.complete();
  }
  /** Is `el` waiting to be laid out, sized by something that is, or placed after it? */
  waits(el: CElement): boolean {
    if ((!this.deferred.size && !this.stepped.size) || !el.isConnected) return false;
    let fixed: CElement | null = null;
    for (let p: CElement | null = el; p && p.nodeType === ELEMENT_NODE; p = p.parentNode) { if (!p.computed) return true; if (p.computed.position === 'fixed') { fixed = p; break; } }
    for (const d of this.stepped.size ? [...this.deferred, ...this.stepped] : this.deferred) {
      if (this.stepped.has(d) && d !== el && d.contains(el)) { let k: CElement = el; while (k.parentNode !== d) k = k.parentNode!; if (!k.box || k.box.gen > (d.box?.gen ?? 0)) return true; }
      if (fixed && !fixed.contains(d)) continue;
      if (el === d || el.contains(d)) return true;
      if (!d.contains(el) && (d.compareDocumentPosition(el) & 4)) return true;
    }
    return false;
  }
  private stepQueued = false;
  /** Go on with what waits, in steps short enough for input to come between them, once this frame is on screen. */
  private queueStep() {
    if (this.stepQueued || (!this.deferred.size && !this.stepped.size)) return;
    this.stepQueued = true;
    const run = () => { this.stepQueued = false; this.step(); };
    const rc = this.comp.rc;
    if (rc && rc.pending) void rc.idle().then(() => setTimeout(run, 0)); else setTimeout(run, 0);
  }
  private step() {
    if (!this.deferred.size && !this.stepped.size) return;
    if (this.needStyle || this.needLayout) { this.schedule(); return; } // (the frame that is coming queues the next step)
    const t0 = performance.now();
    while (this.deferred.size && !this.stepWhole) {
      const d = this.nextDeferred(null);
      if (!d) break;
      const from = d._from!, box = d.box, was = this.deferred.size;
      this.resume(d, STEP_ELEMENTS / 2);
      if (this.needStyle) this.restyle();
      this.needLayout = false;
      this.stepped.add(d);
      // new children of the same kind as the last one laid out are laid out by themselves, as that one was; the page as
      // a whole follows now and then, and at the end (it takes them as they are)
      const to = d._from ? d.childNodes.indexOf(d._from) : d.childNodes.length;
      if (!box || this.deferred.size > was || !this.preLayout(d, box, d.childNodes.indexOf(from), to)) { this.stepWhole = true; break; }
      if (performance.now() - t0 >= STEP_MS) break;
    }
    const n = this.styledTotal;
    if (this.stepWhole || !this.deferred.size || n > this.stepAt * 2) {
      if (performance.now() - t0 > STEP_MS / 2) { this.stepWhole = true; this.queueStep(); return; } // (in a step of its own)
      this.stepAt = n; this.stepWhole = false;
      this.layout();
    }
    this.needDiff = true;
    // (what is on screen is above all of it: the comparison and the tiles below wait for the end)
    if (this.deferred.size || this.stepped.size) this.queueStep(); else this.schedule();
  }
  /** Containers with children laid out ahead of them (see preLayout), and whether the next step lays the page out. */
  private stepped = new Set<CElement>();
  private stepWhole = false;
  private stepAt = 0;
  private styledTotal = 0;
  /** Lay out the children `a` to `b` of a container on their own, in the space the child before them has. False: they
   * have to be laid out with it. */
  private preLayout(el: CElement, box: Box, a: number, b: number): boolean {
    let like: Box | null = null;
    for (let i = a - 1; i >= 0 && !like; i--) { const k = el.childNodes[i].box; if (k && el.childNodes[i].nodeType === ELEMENT_NODE && !k.isPositioned) like = k; }
    if (!like || !like.akey) return false;
    bumpBuild(); bumpGen();
    for (let i = a; i < b; i++) {
      const c = el.childNodes[i] as CElement;
      if (c.nodeType !== ELEMENT_NODE || c.box) continue;
      const k = buildBox(c, this.buildCtx);
      if (!k) continue;
      if (k.isPositioned || k.outer !== 'block') return false;
      k.parent = box;
      assignWithin(k);
      preLayoutBox(k, like);
    }
    return true;
  }
  /** Copy changed independent inherited values from the parent into a clean element's style (and its pseudo-elements')
   * where it does not set them itself; returns the keys that changed, for its children. */
  private inheritIndependent(el: CElement, parent: ComputedStyle, keys: (keyof ComputedStyle)[]): (keyof ComputedStyle)[] | null {
    let cs = el.computed!;
    const R = (o: ComputedStyle) => o as unknown as Record<string, unknown>;
    let out: (keyof ComputedStyle)[] | null = null;
    for (const k of keys) {
      if (cs.specifiedKeys?.includes(k) || R(cs)[k] === R(parent)[k]) continue;
      if (!out) cs = el.computed = ownStyle(cs);
      dropStyleKey(cs);
      R(cs)[k] = R(parent)[k];
      (out ??= []).push(k);
    }
    if (!out) return null;
    for (const w of ['before', 'after', 'marker', 'placeholder'] as const) {
      let ps = el.pseudo[w];
      if (!ps) continue;
      ps = el.pseudo[w] = ownStyle(ps);
      dropStyleKey(ps);
      for (const k of out) if (!ps.specifiedKeys?.includes(k)) R(ps)[k] = R(cs)[k];
    }
    this.pointBoxes(el);
    // only visibility shows; the others are read when hit testing, hovering or selecting
    if (out.includes('visibility')) { this.styledCount++; this.restyled.push(el); if (this.styleLevel < 1) this.styleLevel = 1; }
    return out;
  }
  /** The default ::marker style of each list item style (one per style, so an unchanged item keeps the same object). */
  private markers = new WeakMap<ComputedStyle, ComputedStyle>();
  private defaultMarker(cs: ComputedStyle): ComputedStyle {
    let m = this.markers.get(cs);
    if (!m) {
      m = cloneStyle(cs);
      m.display = 'inline';
      this.markers.set(cs, m);
    }
    return m;
  }

  // ---------------- layout ----------------
  buildCtx: BuildCtx = {
    styleOf: (el: CElement) => el.computed,
    pseudoOf: (el: CElement, which) => (which === 'marker' ? el.pseudo.marker ?? null : (el.pseudo[which] ?? null)),
    contentText: (el: CElement, cs: ComputedStyle) => {
      const c = (cs as ComputedStyle & { content?: string }).content;
      if (c == null || c === 'normal' || c === 'none') return null;
      if (!c.includes('counter')) return contentText(c, el, () => []);
      const which = el.pseudo.before === cs ? 'before' : el.pseudo.after === cs ? 'after' : 'marker';
      if (!this.counting || countedText(el, which) === undefined) { this.counting = true; countAll(cdoc.documentElement, () => { /* (they are being built) */ }); }
      return countedText(el, which) ?? null;
    },
  };

  /** Something shows a CSS counter: they are recounted at each layout. */
  private counting = false;
  layout() {
    if (this.counting) countAll(cdoc.documentElement, el => this.markLayout(el));
    if (this.stepped.size) { for (const d of this.stepped) if (d.isConnected) this.markLayout(d); this.stepped.clear(); }
    bumpGen();
    bumpBuild();
    bumpPass();
    this.hitLayers.clear(); this.stacks.clear();
    const html = cdoc.documentElement;
    this.buildCtx.reuse = !this.fullBuild;
    this.buildCtx.topLayer = topLayer.length ? { root: html, els: topLayer } : undefined;
    this.fullBuild = false;
    const hb = buildBox(html, this.buildCtx);
    this.htmlBox = hb;
    const vp = new Box(null, html.computed!, null);
    vp.w = this.vw; vp.h = viewport.h;
    this.viewportBox = vp;
    if (hb) {
      vp.children = [hb]; hb.parent = vp;
      assignContainingBlocks(vp, vp);
      layoutBox(hb, { cbW: this.vw, cbH: viewport.h });
      hb.x = hb.ml; hb.y = hb.mt;
      layoutAbsChildren(vp);
      fixStaleInternals();
      computeAbsolute(vp, 0, 0);
      this.stickyList = [];
      this.finishBoxes(hb);
      this.comp.stickies = this.stickyList;
      const ext = this.extents(hb, true);
      this.docW = Math.max(this.vw, Math.round(ext.r));
      this.docH = Math.max(this.vh, Math.round(ext.b));
    } else { this.docW = this.vw; this.docH = this.vh; }
    // (while part of the page waits, its height is estimated from what is there, so that it can be scrolled into)
    let full = this.docH;
    for (const d of this.deferred) { const b = d.box, n = d._from ? d.childNodes.indexOf(d._from) : 0; if (b && n > 0 && b.h > 0 && d.childNodes.length > n) full += b.h / n * (d.childNodes.length - n); }
    const sh = full > viewport.h ? `${Math.ceil(full)}px` : '';
    if (this.spacer.style.height !== sh) this.spacer.style.height = sh;
    const sw = this.docW > this.vw ? `${this.docW}px` : '1px';
    if (this.spacer.style.width !== sw) this.spacer.style.width = sw;
    this.needLayout = false;
    this.layoutCount++;
    this.geomEpoch++;
    this.clampScrolls(hb);
    for (const f of this.afterLayout) f();
  }

  /** Set stacking flags and scroll extents on all boxes. */
  finishBoxes(b: Box, inFixed = false, inScroller = false) {
    if (b.inner === 'text') { b.sc = false; b.vpAttached = false; b.hasVp = false; b.hasZ = false; return; }
    b.sc = establishesSC(b);
    const z = b.sc || b.style.position !== 'static';
    if (b.isScroller) {
      const s = this.scrollerExtents(b);
      b.scrollW = s.w; b.scrollH = s.h;
    }
    const st = b.style, pos = st.position;
    // viewport-attached: fixed to the viewport, or sticky to the page's scroll (not a scroller's, not inside a fixed box)
    b.vpAttached = ((pos === 'fixed' && b.fixedRoot) ||
      (pos === 'sticky' && !inFixed && !inScroller && (st.top !== 'auto' || st.bottom !== 'auto' || st.left !== 'auto' || st.right !== 'auto')));
    if (b.vpAttached && pos === 'sticky') this.stickyList.push(b);
    const cf = inFixed || pos === 'fixed', cs = inScroller || (b.isScroller && !!b.parent);
    const ctx = (cf ? 1 : 0) | (cs ? 2 : 0);
    // the subtree is as it was when last walked with the same flags
    if (b.fbG >= b.chg && b.fbCtx === ctx && b.fbSticky) {
      for (const k of b.fbSticky) this.stickyList.push(k);
      b.hasVp = b.vpAttached || b.fbHv;
      b.hasZ = z || b.fbHz;
      return;
    }
    const s0 = this.stickyList.length;
    let hv = false, hz = false;
    for (const c of b.children) { this.finishBoxes(c, cf, cs); if (c.hasVp) hv = true; if (c.hasZ) hz = true; }
    b.fbSticky = this.stickyList.slice(s0); b.fbHv = hv; b.fbCtx = ctx; b.fbG = passGen;
    b.hasVp = b.vpAttached || hv;
    b.fbHz = hz; b.hasZ = z || hz;
  }
  stickyList: Box[] = [];

  scrollerExtents(b: Box): { w: number; h: number } {
    const padL = b.ax + b.bl, padT = b.ay + b.bt;
    const clientW = b.w - b.bl - b.br, clientH = b.h - b.bt - b.bb;
    if (b.el?.localName === 'textarea') {
      // the text area's own wrapped text is its scrollable content
      const st = b.style, font = fontString(st), m = metrics(font);
      const lh = st.lineHeight === 'normal' ? m.ascent + m.descent + m.lineGap : lineHeightPx(st);
      const lines = wrapTextareaLines(b.el.value, font, st.letterSpacing, clientW - b.pl - b.pr);
      return { w: clientW, h: Math.max(clientH, b.pt + lines.length * lh + b.pb) };
    }
    let r = 0, bt = 0;
    for (const c of b.children) {
      const e = this.extents(c, false);
      r = Math.max(r, e.r - padL); bt = Math.max(bt, e.b - padT);
    }
    // block-end padding is part of the scrollable overflow
    let contentBottom = 0;
    for (const c of b.children) {
      if (c.isPositioned) continue;
      // a self-collapsing (empty) block's margins collapse through it into its neighbours'
      const selfCollapsing = c.h === 0 && !c.bt && !c.bb && !c.pt && !c.pb && !(c.lines && c.lines.length);
      contentBottom = Math.max(contentBottom, c.ay + c.h + (selfCollapsing ? 0 : Math.max(0, c.mb)) - padT);
    }
    if (b.lines && b.lines.length) { const l = b.lines[b.lines.length - 1]; contentBottom = Math.max(contentBottom, b.ay + l.top + l.height - padT); }
    bt = Math.max(bt, contentBottom + b.pb);
    let contentRight = 0;
    for (const c of b.children) if (!c.isPositioned) contentRight = Math.max(contentRight, c.ax + c.w + Math.max(0, c.mr) - padL);
    if (b.inner === 'flex' || b.inner === 'grid') r = Math.max(r, contentRight + b.pr);
    return { w: Math.max(clientW, r), h: Math.max(clientH, bt) };
  }

  /** Absolute right/bottom extents of a box and its visible overflow. */
  extents(b: Box, root: boolean): { r: number; b: number } {
    if (!root && b.extG >= b.chg) return { r: b.extR, b: b.extB };
    const e = this.extentsOf(b, root);
    if (!root) { b.extR = e.r; b.extB = e.b; b.extG = passGen; }
    return e;
  }
  private extentsOf(b: Box, root: boolean): { r: number; b: number } {
    let r = b.ax + b.w, bt = b.ay + b.h;
    if (root) { r += Math.max(0, b.mr); bt += Math.max(0, b.mb); }
    if (b.style.position === 'fixed' && !root) return { r: -Infinity, b: -Infinity };
    const clips = b.style.overflowX !== 'visible' || b.style.overflowY !== 'visible';
    if (!clips || root) {
      if (b.lines) for (const l of b.lines) { bt = Math.max(bt, b.ay + l.top + l.height); for (const f of l.frags) r = Math.max(r, b.ax + f.x + f.w); }
      for (const c of b.children) {
        if (c.inner === 'text') continue;
        const e = this.extents(c, false);
        r = Math.max(r, e.r); bt = Math.max(bt, e.b);
      }
    }
    return { r, b: bt };
  }

  clampScrolls(b: Box | null) {
    if (!b || b.csG >= b.chg) return;
    b.csG = passGen;
    if (b.isScroller && b.el) {
      const maxX = Math.max(0, b.scrollW - (b.w - b.bl - b.br)), maxY = Math.max(0, b.scrollH - (b.h - b.bt - b.bb));
      if (b.el.scrollY_ > maxY) b.el.scrollY_ = maxY;
      if (b.el.scrollX_ > maxX) b.el.scrollX_ = maxX;
    }
    for (const c of b.children) this.clampScrolls(c);
  }

  ensureLayout() {
    if (!this.ready) return;
    syncTwins();
    // (code may ask before the window's resize event has come)
    if (innerWidth !== this.winW || innerHeight !== this.winH) this.resized();
    if (this.needStyle) this.restyle();
    if (this.needLayout || !this.htmlBox) { this.layout(); this.needDiff = true; }
    // styles that depend on how large a container turned out (outer containers settle first)
    for (let i = 0; i < 5 && this.containers.size && this.resizedContainers(); i++) {
      this.restyle();
      if (this.needLayout) this.layout();
    }
  }
  /** Elements with a `container-type`. */
  private containers = new Set<CElement>();
  /** Mark what is in the containers whose size now meets other `@container` conditions. */
  private resizedContainers(): boolean {
    let any = false;
    const s = this.styles;
    for (const el of this.containers) {
      if (!el.isConnected || el.computed?.containerType === 'normal') { this.containers.delete(el); continue; }
      const b = el.box;
      if (!b || !s.containerQueries.length) continue;
      const size = { w: b.w - b.bl - b.br - b.pl - b.pr, h: b.h - b.bt - b.bb - b.pt - b.pb }, was = containerSize.get(el);
      if (was && was.w === size.w && was.h === size.h) continue;
      containerSize.set(el, size);
      if (was && s.met(el, was) === s.met(el, size)) continue;
      this.flagUp(el); el.styleDirty = true; (el as CElement & { _childDirty?: boolean })._childDirty = true; this.markBelow(el);
      any = true;
    }
    if (any) this.needStyle = true;
    return any;
  }

  // ---------------- paint ----------------
  /** The scroll position while a frame paints (null: asked for; asking makes the browser lay its page out first). */
  private at: [number, number] | null = null;
  get sx() { return this.at ? this.at[0] : window.scrollX; }
  get sy() { return this.at ? this.at[1] : window.scrollY; }
  makeEnv(): PaintEnv {
    return {
      ctx: this.ctx, dpr: this.dpr, scrollX: this.sx, scrollY: this.sy, vw: this.vw, vh: this.vh, pw: this.vw, ph: this.vh,
      time: performance.now(), focus: this.focusEl, caretOn: this.caretOn, images: this.imageFor,
      stickyOffset: b => this.stickyOffset(b),
      skipBg: this.bgSource,
    };
  }
  bgSource: Box | null = null;

  prepGeom() {
    if (this.envEpoch === this.geomEpoch && this.env && this.env.scrollY === this.sy && this.env.scrollX === this.sx) return;
    this.env = this.makeEnv();
    beginFrame(this.env);
    this.envEpoch = this.geomEpoch;
  }

  frame(t: number) {
    if (!this.ready || (!this.htmlBox && !this.hasContent())) return; // (nothing to show yet)
    try { this.runFrame(t); } finally { this.at = null; }
  }
  private held = false;
  private runFrame(t: number) {
    // (a worker that is behind is not given more to do: the next picture is made once it answers)
    const rc = this.comp.rc;
    if (rc && rc.behind > 3 && !document.hidden) {
      if (!this.held) { this.held = true; void rc.answer().then(() => { this.held = false; this.schedule(); }); }
      return;
    }
    this.inFrame = true;
    for (const f of this.beforePaint.splice(0)) f(t);
    // (a new page is brought up to date only as far as the screen shows: see `deferred`)
    this.ensureLayout();
    if (this.deferred.size) this.fill();
    if (this.waitForFonts()) { this.inFrame = false; return; }
    this.at = [window.scrollX, window.scrollY];
    this.comp.together(() => this.promoteAnims());
    let dirty: [number, number, number, number] | null = null;
    if (this.anim.active) {
      // a frame that only advances animations repaints just the region they cover (before and after)
      const pre = this.paintAll ? null : this.animRect();
      const geo = pre ? this.animGeometry() : null;
      this.anim.tick(animNow());
      if (this.needStyle || this.needLayout) { this.at = null; this.ensureLayout(); this.at = [window.scrollX, window.scrollY]; }
      // an animated size re-runs layout; when nothing around the animated elements moved, the frame still repaints
      // just their region
      if (geo && this.paintAll && this.sameGeometry(geo)) this.paintAll = false;
      if (pre && !this.paintAll) {
        const post = this.animRect();
        if (post) {
          const x0 = Math.min(pre[0], post[0]), y0 = Math.min(pre[1], post[1]), x1 = Math.max(pre[2], post[2]), y1 = Math.max(pre[3], post[3]);
          dirty = [x0, y0, Math.max(0, x1 - x0), Math.max(0, y1 - y0)];
        }
      }
    }
    // work queued by this frame's layout (resize observers) runs before this frame paints, as in the DOM
    if (this.beforePaint.length) {
      this.at = null;
      for (const f of this.beforePaint.splice(0)) f(t);
      this.at = [window.scrollX, window.scrollY];
    }
    this.inFrame = false;
    // a frame whose only change is drawing into app canvases repaints just their region
    if (this.canvasDirty) {
      this.canvasDirty = false;
      const onlyCanvas = !this.paintAll && !this.needPaint && !this.anim.active;
      if (onlyCanvas || (dirty && !this.paintAll)) {
        const cr = this.canvasRect();
        if (!cr) this.paintAll = true;
        else if (cr[2] > 0 && cr[3] > 0) {
          if (!dirty || dirty[2] <= 0 || dirty[3] <= 0) dirty = cr;
          else { const x0 = Math.min(dirty[0], cr[0]), y0 = Math.min(dirty[1], cr[1]), x1 = Math.max(dirty[0] + dirty[2], cr[0] + cr[2]), y1 = Math.max(dirty[1] + dirty[3], cr[1] + cr[3]); dirty = [x0, y0, x1 - x0, y1 - y0]; }
        } else if (onlyCanvas) dirty = [0, 0, 0, 0];
      }
    }
    if (this.needDiff) this.diff();
    // a frame repaints everything that changed (a region, or all), else only what scrolled into view
    if (this.paintAll || (this.needPaint && !dirty)) this.paint();
    else if (dirty && dirty[2] > 0 && dirty[3] > 0) this.paint(dirty);
    else if (this.comp.pending) this.paint([0, 0, 0, 0]);
    this.needPaint = false;
    this.paintAll = false;
    this.frameCount++;
    if (this.hasIslands) this.islands.place();
    this.cover();
    if (this.animating) this.schedule();
    if (this.anim.active) this.scheduleAnim();
    else this.anim.flushEvents();
    if (this.deferred.size || this.stepped.size) this.queueStep();
    else if (this.warmed !== this.stackGen && !this.warming) this.warm();
  }
  private warming = false;
  private warmed = 0;
  /** A tap asks what is under it before anything can react to it: the page's layers are gathered beforehand, once the
   * browser has nothing else to do. */
  private warm() {
    this.warming = true;
    const run = () => {
      this.warming = false;
      if (this.warmed === this.stackGen || !this.htmlBox || this.stale || this.deferred.size) return; // (the coming frame asks again)
      this.hitTest(this.vw / 2, this.vh / 2);
      this.warmed = this.stackGen;
      this.comp.ready();
    };
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback;
    setTimeout(() => { if (ric) ric(run); else run(); }, 150);
  }

  /** Hand the animations the browser's compositor can run to it (see AnimLayer), so that they cost no frames here. */
  private promoteAnims() {
    let fresh: CElement[] | null = null;
    for (const [el, st] of this.anim.states) if (!el.isConnected) { this.anim.states.delete(el); this.comp.dropLayer(el); } else if (!st.judged && !st.promoted) (fresh ??= []).push(el);
    if (!fresh || !this.htmlBox) return;
    // (an element inside another goes into the other's layer: outermost first)
    const depth = (e: CElement) => { let d = 0; for (let p = e.parentNode; p; p = p.parentNode) d++; return d; };
    if (fresh.length > 1) fresh = fresh.map(e => [depth(e), e] as const).sort((a, b) => a[0] - b[0]).map(x => x[1]);
    this.prepGeom();
    // (browsers put a few canvases together quickly, not hundreds: a crowd is painted)
    const crowd = fresh.length > CROWD || this.comp.layers.size > CROWD;
    for (const el of fresh) {
      const st = this.anim.states.get(el)!;
      st.judged = true;
      if (crowd) { st.why = 'crowd'; continue; }
      const b = el.box;
      if (!b || el.isSvg || el.computed !== st.cs) { if (el.computed !== st.cs) st.judged = false; continue; }
      const c = this.anim.compositable(el);
      if (!c || (c.kind === 'back' && (b.children.length || b.lines || b.marker || b.bt || b.br || b.bb || b.bl)) || (b.outer === 'inline' && b.inner === 'inline')) { st.why = 'kind'; continue; }
      let parent = null, inVp = false, bad = false;
      for (let p: Box | null = b; p; p = p.parent) {
        if (p.vpAttached) { inVp = true; if (p.style.position === 'sticky') bad = true; }
        if (p !== b && p.el && !parent) parent = this.comp.layers.get(p.el) ?? null;
        if (p !== b && (p.style.filter !== 'none' || p.style.opacity < 1 || p.style.mixBlendMode !== 'normal')) bad = true;
      }
      if (bad) { st.why = 'ancestor'; continue; }
      if (parent && parent.kind !== 'move' && parent.kind !== 'page') parent = null;
      const q = layerInk(b);
      const page = c.kind === 'move' && !inVp && !this.comp.pageLayer && this.holdsPage(b);
      if (page) {
        if (c.still.opacity !== 1 || !/^(none|translate[XY]?\([0px, ]*\))$/.test(c.still.transform)) continue;
        this.anim.promote(el, false);
        this.comp.addLayer(el, b, 'page', c.effects, c.still, false, null);
        continue;
      }
      if (!q || b.style.visibility === 'hidden') { st.why = 'ink'; continue; }
      // where the page does not scroll it is painted on the viewport's canvases
      const flat = this.docH <= this.vh && this.docW <= this.vw && !this.comp.pageLayer && !this.hasIslands;
      const vp = inVp || flat;
      if (parent && parent.vp !== vp) { st.why = 'parent'; continue; }
      if (q.x1 <= -200 || q.y1 <= -200 || q.x0 >= this.vw + 200 || q.y0 >= this.vh + 200) {
        // far off the screen: only its end state is painted (an endless one waits until it is near)
        if (c.effects.some(e => e.timing.iterations === Infinity)) { st.judged = false; this.anim.promote(el, false); this.offscreen.add(el); continue; }
        this.anim.promote(el, false); this.anim.finishPromoted(el);
        continue;
      }
      if (this.coveredAbove(b, inVp, flat)) { st.why = 'covered'; continue; }
      this.anim.promote(el, c.kind === 'shadow');
      if (!this.comp.addLayer(el, b, c.kind, c.effects, c.still, vp, parent)) this.anim.release(el);
    }
  }
  /** Endless animations of elements far off the screen: not run until they come near it. */
  private offscreen = new Set<CElement>();
  private wakeOffscreen() {
    for (const el of this.offscreen) {
      const st = this.anim.states.get(el);
      if (!st || !el.isConnected || !el.box) { this.offscreen.delete(el); continue; }
      const r = this.rectOf(el)!;
      if (r.y + r.height > -200 && r.y < this.vh + 200) { this.offscreen.delete(el); this.anim.release(el); st.judged = false; this.schedule(); }
    }
  }
  /** Is everything the page's layer paints inside `b` (besides the canvas background)? */
  private holdsPage(b: Box): boolean {
    if (b.w * b.h < this.vw * this.vh * 0.25 && this.docH > this.vh) return false;
    const blank = (k: Box): boolean => k.vpAttached || k.inner === 'text' || k.style.display === 'none' || (k.style.position === 'fixed' && k.fixedRoot) ||
      ((k.w === 0 || k.h === 0) && k.children.every(blank) && !k.lines?.length);
    for (let c = b, p = b.parent; p; c = p, p = p.parent) {
      if (p.vpAttached || p.isScroller || transformMatrix(p)) return false;
      if (p.parent && p !== this.bgSource && p.el !== cdoc.body && p.el !== cdoc.documentElement && (!isTransparent(p.style.backgroundColor) || p.style.backgroundImage !== 'none' || p.bt || p.bb || p.bl || p.br || p.style.boxShadow !== 'none')) return false;
      for (const k of p.children) if (k !== c && !blank(k)) return false;
    }
    return true;
  }
  /** Is something painted over `b` (after it) where its layer would be? */
  private coveredAbove(b: Box, inVp: boolean, flat: boolean): boolean {
    // (a sibling in the same place in the tree is seen through the same scrolling and transforms)
    const beside = (k: Box) => k.parent === b.parent && k.style.position !== 'sticky' && k.style.position !== 'fixed' && b.style.position !== 'sticky' && k.w > 0 && k.h > 0 &&
      (k.ax + 1 >= b.ax + b.w || k.ax + k.w - 1 <= b.ax || k.ay + 1 >= b.ay + b.h || k.ay + k.h - 1 <= b.ay);
    // (border boxes: a neighbour's shadow, or the few pixels an element slides by, may end up under it)
    const own = this.clientRectOf(b, b.ax, b.ay, b.w, b.h, false);
    const over = (k: Box): boolean => {
      // (a pseudo-element's decoration may be under it for the moment it takes)
      if (k === b || k.el?._layer || k.pseudo || beside(k)) return false;
      for (let p = k.parent; p; p = p.parent) if (p === b) return false;
      if (k.vpAttached && !inVp && !flat) return false; // (shown above the page's layers anyway)
      let c = this.clientRectOf(k, k.ax, k.ay, k.w, k.h);
      if (!(c.width > 0 && c.height > 0)) {
        const r = deviceInk(k), d = this.dpr;
        if (!r) return true;
        c = { x: r[0] / d, y: r[1] / d, width: r[2] / d, height: r[3] / d };
      }
      const hit = c.x + 1 < own.x + own.width && c.x + c.width - 1 > own.x && c.y + 1 < own.y + own.height && c.y + c.height - 1 > own.y;
      return hit;
    };
    let inner = b;
    for (let r = b.parent; r && r.parent; r = r.parent) {
      if (!r.sc && r.parent.parent) continue;
      const { L, pos } = this.stackOf(r);
      const pi = pos.indexOf(inner), zi = L.zero.indexOf(inner);
      // (an element that is no stacking context is under all of them)
      if (pi < 0 && zi < 0 && inner.sc) return true;
      if (pi >= 0) { for (let i = pi + 1; i < pos.length; i++) if (over(pos[i])) return true; }
      else { for (let i = zi + 1; i < L.zero.length; i++) if (over(L.zero[i])) return true; for (const k of pos) if (over(k)) return true; }
      inner = r;
      if (r.vpAttached && !inVp) break;
    }
    return false;
  }

  /** Paint: with no region everything is damaged, with a device-pixel viewport region only that; an empty region paints
   * only what is pending (tiles that scrolled into view, sticky boxes that moved). */
  paint(dirty?: [number, number, number, number]) {
    if (this.needDiff) this.diff(); // (keeps the subtree rects painting culls with current)
    this.canvasBg();
    this.markAnimated();
    if (!dirty) this.comp.damageAll();
    else if (dirty[2] > 0 && dirty[3] > 0) { const d = this.dpr; this.comp.damageClient(dirty[0] / d, dirty[1] / d, (dirty[0] + dirty[2]) / d, (dirty[1] + dirty[3]) / d); }
    this.comp.render();
    this.needPaint = false;
  }
  /** The canvas background: the html element's, else the body's (propagated). */
  private bg = 'white';
  canvasBg() {
    const hb = this.htmlBox;
    let bg = 'white';
    this.bgSource = null;
    if (hb) {
      const body = hb.children.find(c => c.el === cdoc.body) ?? null;
      if (!isTransparent(hb.style.backgroundColor)) { bg = hb.style.backgroundColor; this.bgSource = null; }
      else if (body && !isTransparent(body.style.backgroundColor)) { bg = body.style.backgroundColor; this.bgSource = body; }
      if (hb.style.colorScheme?.includes('dark') && bg === 'white') bg = '#121212';
    }
    this.bg = bg;
  }
  paintBackground(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, w: number, h: number) {
    const bg = this.bg, c = parseColor(bg);
    ctx.fillStyle = c && c[3] < 1 ? 'white' : bg;
    ctx.fillRect(0, 0, w, h);
    if (c && c[3] < 1) { ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h); }
  }
  paintOverlays(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) { let any = false; for (const o of this.overlays) if (o(ctx as CanvasRenderingContext2D)) any = true; return any; }
  envChanged() { this.envEpoch = -1; }
  get pageColor() { return this.bg; }
  get stale() { return this.needStyle || this.needLayout || this.needDiff; }
  get cullGen() { return this.damager.generation; }
  /** Animated values are written into styles without a comparison, so the extents recorded for an animated box, its
   * subtree and its ancestors are stale: they are marked (with a new stamp each paint) and never culled. */
  animStamp = 0;
  private markAnimated() {
    const st = ++this.animStamp;
    if (!this.anim.active) return;
    for (const el of this.anim.states.keys()) {
      if (!this.anim.running(el)) continue;
      const b = el.box;
      if (!b) continue;
      b.animRoot = st;
      b.animShift = this.damager.shift(b);
      for (let p: Box | null = b; p && p.noCull !== st; p = p.parent) p.noCull = st;
    }
  }

  // ---------------- sticky ----------------
  stickyOffset(b: Box): { x: number; y: number } {
    const s = b.style;
    if (s.position !== 'sticky') return { x: 0, y: 0 };
    // nearest scrollport
    let sc: Box | null = null; let fixed = false;
    for (let p = b.parent; p; p = p.parent) {
      if (p.isScroller && p.parent) { sc = p; break; }
      if (p.style.position === 'fixed') { fixed = true; break; }
    }
    let portTop: number, portH: number, portLeft: number, portW: number;
    if (sc && sc.el) {
      portTop = sc.ay + sc.bt + sc.el.scrollY_; portH = sc.h - sc.bt - sc.bb;
      portLeft = sc.ax + sc.bl + sc.el.scrollX_; portW = sc.w - sc.bl - sc.br;
      // sticky uses the scrollport inset by padding
      portTop += sc.pt; portH -= sc.pt + sc.pb;
    } else if (fixed) { portTop = 0; portH = this.vh; portLeft = 0; portW = this.vw; }
    else { portTop = this.sy; portH = this.vh; portLeft = this.sx; portW = this.vw; }
    const p = b.parent!;
    // containing block: parent's content box
    const cbTop = p.ay + p.bt + p.pt, cbBottom = p.ay + p.h - p.bb - p.pb;
    const lc = (v: unknown, basis: number) => (typeof v === 'number' ? v : v && typeof v === 'object' && 'px' in (v as object) ? (v as { px: number; pct: number }).px + (v as { px: number; pct: number }).pct * basis / 100 : 0);
    let dy = 0;
    const y = b.ay, h = b.h;
    if (s.top !== 'auto') {
      const lim = portTop + lc(s.top, portH);
      if (y < lim) dy = Math.min(lim - y, Math.max(0, cbBottom - (y + h) - Math.max(0, b.mb)));
    }
    if (s.bottom !== 'auto') {
      const lim = portTop + portH - lc(s.bottom, portH);
      if (y + h + dy > lim) dy = Math.max(lim - (y + h), -(Math.max(0, y - cbTop - Math.max(0, b.mt))));
    }
    let dx = 0;
    if (s.left !== 'auto') {
      const lim = portLeft + lc(s.left, portW);
      const cbRight = p.ax + p.w - p.br - p.pr;
      if (b.ax < lim) dx = Math.min(lim - b.ax, Math.max(0, cbRight - (b.ax + b.w)));
    }
    void portW;
    return { x: dx, y: dy };
  }

  // ---------------- geometry ----------------
  /** Map a client point through the ops chain into box-local layout coordinates; null if clipped away. */
  static mapIn(ops: Op[], x: number, y: number): { x: number; y: number } | null {
    for (const o of ops) {
      if (o.k === 'tr') { x -= o.x; y -= o.y; }
      else if (o.k === 'mat') { const p = o.m.inverse().transformPoint(new DOMPoint(x, y)); if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null; x = p.x; y = p.y; }
      else if (x < o.x || y < o.y || x >= o.x + o.w || y >= o.y + o.h) return null;
    }
    return { x, y };
  }
  static mapOut(ops: Op[], x: number, y: number): { x: number; y: number } {
    for (let i = ops.length - 1; i >= 0; i--) {
      const o = ops[i];
      if (o.k === 'tr') { x += o.x; y += o.y; }
      else if (o.k === 'mat') { const p = o.m.transformPoint(new DOMPoint(x, y)); x = p.x; y = p.y; }
    }
    return { x, y };
  }
  selfOps(b: Box): Op[] {
    const ops: Op[] = [];
    const m = transformMatrix(b); if (m) ops.push({ k: 'mat', m });
    if (b.style.position === 'sticky') { const s = this.stickyOffset(b); if (s.x || s.y) ops.push({ k: 'tr', x: s.x, y: s.y }); }
    return ops;
  }
  boxOps(b: Box): Op[] { return [...chainOf(b), ...this.selfOps(b)]; }

  /** Client rect of a layout-space rect owned by box `b` (in b's coordinate space incl. own transform). */
  clientRectOf(b: Box, x: number, y: number, w: number, h: number, own = true): Rect {
    this.prepGeom();
    const ops = own ? this.boxOps(b) : chainOf(b);
    if (!ops.some(o => o.k === 'mat')) {
      const p = Engine.mapOut(ops, x, y);
      return { x: p.x, y: p.y, width: w, height: h };
    }
    const pts = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]].map(([px, py]) => Engine.mapOut(ops, px, py));
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    const x0 = Math.min(...xs), y0 = Math.min(...ys);
    return { x: x0, y: y0, width: Math.max(...xs) - x0, height: Math.max(...ys) - y0 };
  }

  boxesOf(el: CElement): Box[] {
    if (el.box) return [el.box];
    // display: contents → children boxes
    if (el.computed?.display === 'contents') {
      const out: Box[] = [];
      for (const c of el.childNodes) {
        if (c.nodeType === ELEMENT_NODE) out.push(...this.boxesOf(c as CElement));
        else if (c.box) out.push(c.box);
      }
      return out;
    }
    return [];
  }

  rectOfBox(b: Box): Rect | null {
    if (b.outer === 'inline' && b.inner === 'inline') {
      const owner = this.ifcOwner(b);
      if (!owner || !b.inlineFrags || !b.inlineFrags.length) return this.unionTextRects(b);
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const f of b.inlineFrags) {
        const r = this.clientRectOf(owner, owner.ax + f.x, owner.ay + f.y, f.w, f.h, false);
        x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
      }
      return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
    }
    if (b.inner === 'text') return this.unionTextRects(b);
    return this.clientRectOf(b, b.ax, b.ay, b.w, b.h);
  }

  ifcOwner(b: Box): Box | null {
    for (let p = b.parent; p; p = p.parent) if (p.lines) return p;
    return null;
  }

  textRects(tb: Box): Rect[] {
    const owner = this.ifcOwner(tb);
    if (!owner || !owner.lines) return [];
    const out: Rect[] = [];
    for (const l of owner.lines) for (const f of l.frags) {
      if (f.box !== tb) continue;
      const m = metrics(f.font);
      const lh = f.style.lineHeight;
      void lh;
      const top = f.baseline - m.ascent, h = m.ascent + m.descent;
      out.push(this.clientRectOf(owner, owner.ax + f.x, owner.ay + top, f.w, h, false));
    }
    return out;
  }
  unionTextRects(b: Box): Rect | null {
    const rs: Rect[] = [];
    const walk = (x: Box) => { if (x.inner === 'text') rs.push(...this.textRects(x)); for (const c of x.children) walk(c); };
    walk(b);
    if (!rs.length) return null;
    const x0 = Math.min(...rs.map(r => r.x)), y0 = Math.min(...rs.map(r => r.y));
    return { x: x0, y: y0, width: Math.max(...rs.map(r => r.x + r.width)) - x0, height: Math.max(...rs.map(r => r.y + r.height)) - y0 };
  }

  rectOf(el: CElement): Rect | null {
    this.settle(el);
    if (el === cdoc.documentElement) return { x: -window.scrollX, y: -window.scrollY, width: this.vw, height: this.htmlBox?.h ?? 0 };
    if (el.isSvg && el.localName !== 'svg') return this.svgChildRect(el);
    const boxes = this.boxesOf(el);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const b of boxes) {
      const r = this.rectOfBox(b); if (!r) continue;
      x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.width); y1 = Math.max(y1, r.y + r.height);
    }
    if (x0 === Infinity) return { x: 0, y: 0, width: 0, height: 0 };
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  }

  /** The outer <svg> an SVG element is drawn by, and the content box of it in the page's coordinates. */
  private svgRoot(el: CElement): { root: CElement; b: Box; x: number; y: number; w: number; h: number } | null {
    let root: CElement | null = el;
    while (root && !(root.localName === 'svg' && root.box)) root = root.parentNode;
    const b = root?.box;
    return root && b ? { root, b, x: b.ax + b.bl + b.pl, y: b.ay + b.bt + b.pt, w: b.w - b.bl - b.br - b.pl - b.pr, h: b.h - b.bt - b.bb - b.pt - b.pb } : null;
  }
  svgChildRect(el: CElement): Rect {
    const s = this.svgRoot(el);
    if (!s) return { x: 0, y: 0, width: 0, height: 0 };
    const r = rectIn(el, s.root, s.w, s.h);
    if (Number.isNaN(r.x)) return { x: 0, y: 0, width: 0, height: 0 };
    return this.clientRectOf(s.b, s.x + r.x, s.y + r.y, r.w, r.h);
  }
  /** SVG: getBBox, and the matrices from an element's coordinates to its outer <svg> and to the window. */
  svgGeometry(el: CElement, what: 'box' | 'ctm' | 'screen') {
    this.settle(el);
    const s = this.svgRoot(el);
    if (!s) return null;
    const { m, vw, vh } = matrixIn(el, s.root, s.w, s.h);
    if (what === 'box') return bboxOf(el, vw, vh);
    if (what === 'ctm') return m;
    // (the box may be transformed: the matrix follows from where three of its points are)
    const at = (x: number, y: number) => Engine.mapOut(this.boxOps(s.b), s.x + x, s.y + y);
    this.prepGeom();
    const o = at(0, 0), i = at(1, 0), j = at(0, 1);
    return new DOMMatrix([i.x - o.x, i.y - o.y, j.x - o.x, j.y - o.y, o.x, o.y]).multiply(m);
  }

  rangeRects(node: CNode, start: number, end: number): DOMRect[] {
    this.settle(node.parentNode);
    const tb = node.box;
    if (!tb || tb.inner !== 'text') return [];
    const owner = this.ifcOwner(tb);
    if (!owner?.lines) return [];
    const out: DOMRect[] = [];
    const rect = (f: TextFrag, pre: number, w: number) => {
      const m = metrics(f.font), r = this.clientRectOf(owner, owner.ax + f.x + pre, owner.ay + f.baseline - m.ascent, w, m.ascent + m.descent, false);
      out.push(new DOMRect(r.x, r.y, r.width, r.height));
    };
    let first = null as TextFrag | null, before = null as TextFrag | null;
    // map node data offsets to processed text offsets (whitespace collapsing keeps indices close enough)
    for (const l of owner.lines) for (const f of l.frags) {
      if (f.box !== tb) continue;
      first ??= f; if (f.end <= start) before = f;
      const a = Math.max(start, f.start), e = Math.min(end, f.end);
      if (e <= a && !(start === end && start >= f.start && start <= f.end)) continue;
      const { letterSpacing: ls, wordSpacing: ws } = tb.style;
      const pre = measure(f.font, f.text.slice(f.start, a), ls, ws);
      const w = measure(f.font, f.text.slice(a, e), ls, ws);
      rect(f, pre, w);
    }
    // (white space that is not drawn, as at the end of a line, is at the end of the text before it, without a width)
    const near = before ?? first;
    if (!out.length && near) rect(near, near === before ? measure(near.font, near.text.slice(near.start, near.end), tb.style.letterSpacing, tb.style.wordSpacing) : 0, 0);
    return out;
  }

  scrollOf(el: CElement) {
    this.settle(el);
    const b = el.box;
    const z = { scrollWidth: 0, scrollHeight: 0, clientWidth: 0, clientHeight: 0, clientTop: 0, clientLeft: 0, offsetWidth: 0, offsetHeight: 0, offsetTop: 0, offsetLeft: 0, offsetParent: null as CElement | null };
    if (el === cdoc.documentElement) return { ...z, scrollWidth: this.docW, scrollHeight: this.docH, clientWidth: this.vw, clientHeight: viewport.h, offsetWidth: this.vw, offsetHeight: Math.round(this.htmlBox?.h ?? 0) };
    if (!b) {
      if (el.computed?.display === 'contents' || !el.computed) return z;
      return z;
    }
    const inline = b.outer === 'inline' && b.inner === 'inline';
    const r = inline ? this.rectOfBox(b) : null;
    const clientW = inline ? 0 : b.w - b.bl - b.br, clientH = inline ? 0 : b.h - b.bt - b.bb;
    // offsetParent: nearest positioned ancestor, or td/th/table, or body
    let op: CElement | null = null;
    if (el.computed?.position !== 'fixed') {
      for (let p = el.parentNode; p; p = p.parentNode) {
        const cs = p.computed; if (!cs) continue;
        if (p === cdoc.body || cs.position !== 'static' || p.localName === 'td' || p.localName === 'th' || p.localName === 'table' || cs.transform !== 'none') { op = p; break; }
      }
    }
    let ox = 0, oy = 0;
    if (op) {
      const ob = op.box;
      const bx = inline && r ? r.x + window.scrollX : b.ax, by = inline && r ? r.y + window.scrollY : b.ay;
      if (ob && op !== cdoc.body) { ox = bx - (ob.ax + ob.bl); oy = by - (ob.ay + ob.bt); }
      else { ox = bx; oy = by; }
    }
    return {
      scrollWidth: b.isScroller ? Math.round(b.scrollW) : Math.round(Math.max(clientW, this.overflowW(b))),
      scrollHeight: b.isScroller ? Math.round(b.scrollH) : Math.round(Math.max(clientH, this.overflowH(b))),
      clientWidth: Math.round(clientW), clientHeight: Math.round(clientH),
      clientTop: Math.round(b.bt), clientLeft: Math.round(b.bl),
      offsetWidth: Math.round(inline && r ? r.width : b.w), offsetHeight: Math.round(inline && r ? r.height : b.h),
      offsetTop: Math.round(oy), offsetLeft: Math.round(ox), offsetParent: op,
    };
  }
  overflowW(b: Box) { const e = this.extents(b, false); return e.r - (b.ax + b.bl); }
  overflowH(b: Box) { const e = this.extents(b, false); return e.b - (b.ay + b.bt); }

  setScroll(el: CElement, left: number | null, top: number | null, smooth: boolean) {
    if (el === cdoc.documentElement || el === cdoc.body) {
      window.scrollTo({ left: left ?? window.scrollX, top: top ?? window.scrollY, behavior: smooth ? 'smooth' : 'instant' as ScrollBehavior });
      return;
    }
    if ((top ?? 0) > 0 || (left ?? 0) > 0) this.settle(el); else this.ensureLayout();
    const b = el.box;
    if (!b || !b.isScroller) { return; }
    const maxX = Math.max(0, b.scrollW - (b.w - b.bl - b.br)), maxY = Math.max(0, b.scrollH - (b.h - b.bt - b.bb));
    const tx = left == null ? el.scrollX_ : Math.max(0, Math.min(maxX, left));
    const ty = top == null ? el.scrollY_ : Math.max(0, Math.min(maxY, top));
    const sm = smooth || b.style.scrollBehavior === 'smooth';
    if (!sm) this.applyScroll(el, tx, ty);
    else this.animateScroll(el, tx, ty);
  }
  applyScroll(el: CElement, x: number, y: number) {
    if (el.scrollX_ === x && el.scrollY_ === y) return;
    el.scrollX_ = x; el.scrollY_ = y;
    this.geomEpoch++;
    this.requestDiff();
    this.queueScrollEvent(el);
  }
  scrollEventsQueued = new Set<CElement>();
  queueScrollEvent(el: CElement) {
    if (this.scrollEventsQueued.has(el)) return;
    this.scrollEventsQueued.add(el);
    this.beforePaint.push(() => { this.scrollEventsQueued.delete(el); this.dispatchSimple(el, 'scroll', false); });
    this.schedule();
  }
  scrollAnims = new Map<CElement, number>();
  animateScroll(el: CElement, tx: number, ty: number) {
    const sx = el.scrollX_, sy = el.scrollY_;
    const t0 = performance.now(), dur = Math.min(700, Math.max(150, Math.hypot(tx - sx, ty - sy) * 0.6));
    const id = (this.scrollAnims.get(el) ?? 0) + 1;
    this.scrollAnims.set(el, id);
    const step = () => {
      if (this.scrollAnims.get(el) !== id) return;
      const k = Math.min(1, (performance.now() - t0) / dur);
      const e = 1 - Math.pow(1 - k, 3);
      this.applyScroll(el, sx + (tx - sx) * e, sy + (ty - sy) * e);
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  scrollIntoView(el: CElement, opts: ScrollIntoViewOptions | boolean | undefined) {
    this.complete();
    const o: ScrollIntoViewOptions = typeof opts === 'boolean' ? { block: opts ? 'start' : 'end' } : (opts ?? {});
    const block = o.block ?? 'start', inline = o.inline ?? 'nearest';
    const smooth = o.behavior === 'smooth';
    const cs = el.computed;
    const px = (l: Len | 'auto' | undefined, of: number) => (l == null || l === 'auto' ? 0 : resolveLen(l, of));
    const mt = px(cs?.scrollMarginTop, 0), mb = px(cs?.scrollMarginBottom, 0), ml = px(cs?.scrollMarginLeft, 0), mr = px(cs?.scrollMarginRight, 0);
    let r = this.rectOf(el)!;
    const align = (start: number, size: number, pStart: number, pSize: number, mode: string) => {
      if (mode === 'start') return start - pStart;
      if (mode === 'end') return start + size - (pStart + pSize);
      if (mode === 'center') return start + size / 2 - (pStart + pSize / 2);
      // nearest
      if (start < pStart && start + size <= pStart + pSize) return start - pStart;
      if (start + size > pStart + pSize && start >= pStart) return Math.min(start - pStart, start + size - (pStart + pSize));
      return 0;
    };
    // (scroll-padding narrows the part of a scroller things are brought into)
    const pad = (st: ComputedStyle | null | undefined, size: number, y: boolean, f: (offset: number, size: number) => number) => {
      const a = px(y ? st?.scrollPaddingTop : st?.scrollPaddingLeft, size), z = px(y ? st?.scrollPaddingBottom : st?.scrollPaddingRight, size);
      return f(a, size - a - z);
    };
    // inner scrollers
    for (let p = el.parentNode; p && p !== cdoc.body; p = p.parentNode) {
      const b = p.box;
      if (!b || !b.isScroller) continue;
      const pr = this.rectOfBox(b)!;
      const left = pr.x + b.bl, top = pr.y + b.bt, pw = b.w - b.bl - b.br, ph = b.h - b.bt - b.bb;
      const dy = pad(b.style, ph, true, (o, n) => align(r.y - mt, r.height + mt + mb, top + o, n, block));
      const dx = pad(b.style, pw, false, (o, n) => align(r.x - ml, r.width + ml + mr, left + o, n, inline));
      if (dx || dy) {
        const nx = p.scrollX_ + dx, ny = p.scrollY_ + dy;
        const before = { x: p.scrollX_, y: p.scrollY_ };
        this.setScroll(p, nx, ny, smooth);
        if (!smooth) { r = { ...r, x: r.x - (p.scrollX_ - before.x), y: r.y - (p.scrollY_ - before.y) }; }
        else {
          const maxY = Math.max(0, b.scrollH - ph);
          const cy = Math.max(0, Math.min(maxY, ny));
          r = { ...r, y: r.y - (cy - before.y) };
        }
      }
      if (p.computed?.position === 'fixed') return;
    }
    // document
    const fixedChain = (() => { for (let p: CElement | null = el; p; p = p.parentNode) if (p.computed?.position === 'fixed') return true; return false; })();
    if (fixedChain) return;
    const hs = cdoc.documentElement.computed;
    const dy = pad(hs, this.vh, true, (o, n) => align(r.y - mt, r.height + mt + mb, o, n, block));
    const dx = pad(hs, this.vw, false, (o, n) => align(r.x - ml, r.width + ml + mr, o, n, inline));
    if (dx || dy) window.scrollTo({ left: window.scrollX + dx, top: window.scrollY + dy, behavior: smooth ? 'smooth' : ('instant' as ScrollBehavior) });
  }

  focus(el: CElement | null, opts?: FocusOptions) { this.focusImpl(el, opts); }
  focusImpl: (el: CElement | null, opts?: FocusOptions) => void = () => {};
  activeElement(): CElement | null { return this.focusEl; }
  computedStyleOf(el: CElement, pseudo?: string | null): ComputedStyle | null {
    if (this.needStyle) this.restyle();
    if (this.deferred.size && !el.computed) this.complete();
    if (pseudo) { const k = pseudo.replace(/^:+/, '') as 'before' | 'after' | 'marker' | 'placeholder' | 'backdrop'; return el.pseudo[k] ?? null; }
    return el.computed;
  }
  click(el: CElement) { this.clickImpl(el); }
  clickImpl: (el: CElement) => void = () => {};

  // ---------------- hit testing ----------------
  hitTest(cx: number, cy: number): Hit | null {
    this.ensureLayout();
    if (!this.htmlBox) return null;
    this.prepGeom();
    // (one tap asks several times)
    const geo = `${passGen}|${this.geomEpoch}|${this.sx}|${this.sy}`, key = `${geo}|${cx}|${cy}`;
    if (key === this.lastHitKey) return this.lastHit;
    if (geo !== this.dysKey) { this.dysKey = geo; this.dys.clear(); }
    const h = this.hitAt(cx, cy);
    this.lastHitKey = key; this.lastHit = h;
    return h;
  }
  private dysKey = '';
  private lastHitKey = '';
  private lastHit: Hit | null = null;
  /** How far down everything a box's chain does to it is, when it only scrolls and clips (NaN: more than that). */
  private dys = new Map<Box, number>();
  private dyOf(b: Box): number {
    const pos = b.style.position;
    if (!b.parent) return 0;
    if (!b.parent.parent) return -this.env.scrollY;
    if (pos === 'fixed' && b.fixedRoot) return 0;
    const via = (pos === 'absolute' || pos === 'fixed') && b.cb ? b.cb : b.parent;
    if (!via.parent) return pos === 'fixed' ? 0 : -this.env.scrollY;
    let d = this.dys.get(via);
    if (d === undefined) {
      const s = via.style;
      d = s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none' ? (transformMatrix(via) ? NaN : 0) : 0;
      if (s.position === 'sticky') d += this.stickyOffset(via).y;
      if (via.el?.scrollY_) d -= via.el.scrollY_;
      d += this.dyOf(via);
      this.dys.set(via, d);
    }
    return d;
  }
  /** The heights (layout coordinates) at which each of `boxes` can be hit, and whose scrolling and sticking moves it. */
  private spansOf(boxes: (Box | null)[], text: boolean): Spans {
    const n = boxes.length, y = new Float64Array(n * 2), via = new Int32Array(n), of: Box[] = [], at = new Map<Box, number>();
    // (the nearest box above that moves what it holds)
    const movers = new Map<Box, Box>();
    const mover = (b: Box): Box => {
      const pos = b.style.position;
      if (!b.parent?.parent || pos === 'fixed') return b;
      const via = pos === 'absolute' && b.cb ? b.cb : b.parent;
      let m = movers.get(via);
      if (!m) {
        const s = via.style;
        m = via.isScroller || s.position === 'sticky' || s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none' || !via.parent ? via : mover(via);
        movers.set(via, m);
      }
      return m;
    };
    for (let i = 0; i < n; i++) {
      const b = boxes[i], s = b?.style;
      y[2 * i] = -Infinity; y[2 * i + 1] = Infinity;
      if (!b || !s || s.position === 'sticky' || s.transform !== 'none' || s.translate !== 'none' || s.scale !== 'none' || s.rotate !== 'none' || (text && b.isScroller)) continue;
      if (text) {
        const ls = b.lines;
        if (!ls?.length) continue;
        y[2 * i] = b.ay + Math.min(0, ls[0].top) - 60; y[2 * i + 1] = b.ay + Math.max(b.h, ls[ls.length - 1].top + ls[ls.length - 1].height) + 60;
      } else { y[2 * i] = b.ay; y[2 * i + 1] = b.ay + b.h; }
      const k = mover(b);
      let v = at.get(k);
      if (v === undefined) { v = of.push(b) - 1; at.set(k, v); }
      via[i] = v;
    }
    return { y, via, of };
  }
  /** Heights of a point in the layout coordinates of each group of `sp` (NaN: not known, everything may be there). */
  private spanYs(sp: Spans, cy: number): number[] { return sp.of.map(b => cy - this.dyOf(b)); }
  private hitAt(cx: number, cy: number): Hit | null {
    const h = this.hitSC(this.htmlBox!, cx, cy);
    if (h) return h;
    const bodyBox = cdoc.body.box;
    return bodyBox ? { el: cdoc.body, box: bodyBox } : { el: cdoc.documentElement, box: this.htmlBox! };
  }

  private local(b: Box, cx: number, cy: number, own = true) {
    return Engine.mapIn(own ? this.boxOps(b) : chainOf(b), cx, cy);
  }

  private boxHit(b: Box, cx: number, cy: number): boolean {
    if (b.style.pointerEvents === 'none' || b.style.visibility === 'hidden') return false;
    const p = this.local(b, cx, cy);
    if (!p) return false;
    if (p.x < b.ax || p.y < b.ay || p.x >= b.ax + b.w || p.y >= b.ay + b.h) return false;
    const r = radii(b);
    if (r) {
      // corner test
      const lx = p.x - b.ax, ly = p.y - b.ay;
      const inCorner = (cx0: number, cy0: number, rx: number, ry: number) => rx > 0 && ry > 0 && ((lx - cx0) ** 2) / (rx * rx) + ((ly - cy0) ** 2) / (ry * ry) > 1;
      if (lx < r[0] && ly < r[1] && inCorner(r[0], r[1], r[0], r[1])) return false;
      if (lx > b.w - r[2] && ly < r[3] && inCorner(b.w - r[2], r[3], r[2], r[3])) return false;
      if (lx > b.w - r[4] && ly > b.h - r[5] && inCorner(b.w - r[4], b.h - r[5], r[4], r[5])) return false;
      if (lx < r[6] && ly > b.h - r[7] && inCorner(r[6], b.h - r[7], r[6], r[7])) return false;
    }
    return true;
  }

  private elOf(b: Box): CElement | null {
    for (let x: Box | null = b; x; x = x.parent) {
      if (x.el) return x.el;
      if (x.pseudo && x.node && x.node.nodeType === ELEMENT_NODE) return x.node as CElement;
      if (x.node && x.node.nodeType === TEXT_NODE) return x.node.parentNode;
    }
    return null;
  }

  /** The layers of each stacking context gathered by hit tests, while nothing has changed (a tap makes several). */
  private hitLayers = new Map<Box, { L: Layers; pos: Box[]; neg: Box[]; text: Spans; blocks: Spans }>();
  private hitKey = 0;
  /** Changes with the box tree or the stacking of it. */
  private stackGen = 1;
  /** What is stacked in `r` above its plain content, as layersOf has it. */
  private stackOf(r: Box): { L: Layers; pos: Box[] } {
    if (this.stackGen !== this.hitKey) { this.hitLayers.clear(); this.stacks.clear(); this.hitKey = this.stackGen; }
    let e = this.hitLayers.get(r) ?? this.stacks.get(r);
    if (!e) {
      const L: Layers = { neg: [], blocks: [], inlines: [], zero: [], pos: [], floats: [] };
      if (r.inner !== 'replaced') collectZ(r, L, !!r.parent?.parent && !r.sc);
      e = { L, pos: stable(L.pos) };
      this.stacks.set(r, e);
    }
    return e;
  }
  private stacks = new Map<Box, { L: Layers; pos: Box[] }>();
  private layersOf(r: Box, cx: number, cy: number) {
    if (this.stackGen !== this.hitKey) { this.hitLayers.clear(); this.stacks.clear(); this.hitKey = this.stackGen; }
    let e = this.hitLayers.get(r);
    if (!e) {
      const L: Layers = { neg: [], blocks: [], inlines: [], zero: [], pos: [], floats: [] };
      if (r.lines) L.inlines.push(r);
      // (a large page is not gone through for one point, when the last frame knows where everything is)
      if (r === this.htmlBox && !this.needDiff && !this.needLayout && !this.anim.active && this.cullGen) {
        collectAt(r, L, cx + this.env.scrollX, cy + this.env.scrollY, this.cullGen, this.animStamp);
        return { L, pos: stable(L.pos), neg: stable(L.neg), text: this.spansOf(L.inlines.map(i => 'atomic' in i ? null : i), true), blocks: this.spansOf(L.blocks, false) };
      }
      if (r.inner !== 'replaced') collect(r, L, r, !!r.parent?.parent && !r.sc);
      e = { L, pos: stable(L.pos), neg: stable(L.neg), text: this.spansOf(L.inlines.map(i => 'atomic' in i ? null : i), true), blocks: this.spansOf(L.blocks, false) };
      this.hitLayers.set(r, e);
    }
    return e;
  }
  private hitSC(r: Box, cx: number, cy: number): Hit | null {
    const s = r.style;
    if (s.visibility === 'collapse') return null;
    const { L, pos, neg, text, blocks } = this.layersOf(r, cx, cy);
    for (let i = pos.length - 1; i >= 0; i--) { const h = this.hitSC(pos[i], cx, cy); if (h) return h; }
    for (let i = L.zero.length - 1; i >= 0; i--) { const h = this.hitSC(L.zero[i], cx, cy); if (h) return h; }
    let ys = L.inlines.length ? this.spanYs(text, cy) : [];
    for (let i = L.inlines.length - 1; i >= 0; i--) {
      const y = ys[text.via[i]];
      if (y < text.y[2 * i] || y >= text.y[2 * i + 1]) continue;
      const it = L.inlines[i];
      if ('atomic' in it) { if (it.atomic.pseudo !== 'marker') { const h = this.hitSC(it.atomic, cx, cy); if (h) return h; } }
      else { const h = this.hitInline(it, cx, cy); if (h) return h; }
    }
    ys = L.blocks.length ? this.spanYs(blocks, cy) : [];
    for (let i = L.blocks.length - 1; i >= 0; i--) { const y = ys[blocks.via[i]]; if (y < blocks.y[2 * i] || y >= blocks.y[2 * i + 1]) continue; const h = this.hitOwn(L.blocks[i], cx, cy); if (h) return h; }
    for (let i = neg.length - 1; i >= 0; i--) { const h = this.hitSC(neg[i], cx, cy); if (h) return h; }
    if (r.parent?.parent) return this.hitOwn(r, cx, cy);
    return null;
  }
  /** The element under the point, if it is in the box itself (for an <svg>: the shape there). */
  private hitOwn(b: Box, cx: number, cy: number): Hit | null {
    if (!this.boxHit(b, cx, cy)) return null;
    const el = this.elOf(b);
    if (el && b.inner === 'replaced' && el.localName === 'svg') {
      const p = this.local(b, cx, cy)!;
      const shape = hitSvg(el, p.x - (b.ax + b.bl + b.pl), p.y - (b.ay + b.bt + b.pt), b.w - b.bl - b.br - b.pl - b.pr, b.h - b.bt - b.bb - b.pt - b.pb, this.ctx);
      if (shape) return { el: shape, box: b };
    }
    return el ? { el, box: b } : null;
  }

  private hitInline(owner: Box, cx: number, cy: number): Hit | null {
    const ls = owner.lines;
    if (!ls || !ls.length) return null;
    const pt = Engine.mapIn([...chainOf(owner), ...this.selfOps(owner).filter(o => owner.sc || o.k !== 'mat'), ...contentOps(owner).filter(o => o.k !== 'mat')], cx, cy);
    if (!pt) return null;
    const lx = pt.x - owner.ax, ly = pt.y - owner.ay;
    // text fragments (topmost = last)
    for (let li = ls.length - 1; li >= 0; li--) {
      const l = ls[li];
      if (ly < l.top || ly >= l.top + l.height) continue;
      for (let i = l.frags.length - 1; i >= 0; i--) {
        const f = l.frags[i];
        if (lx >= f.x && lx < f.x + f.w) {
          const tb = f.box;
          if (tb.style.pointerEvents === 'none' || tb.style.visibility === 'hidden') continue;
          const el = this.elOf(tb);
          if (el) return { el: this.deepestInline(owner, el, lx, ly), box: tb, text: tb.node && tb.node.nodeType === TEXT_NODE ? tb.node as CText : undefined };
        }
      }
    }
    // inline boxes (padding areas)
    const inl: Box[] = [];
    const walk = (b: Box) => { for (const c of b.children) if (c.outer === 'inline' && c.inner === 'inline') { inl.push(c); walk(c); } };
    walk(owner);
    for (let i = inl.length - 1; i >= 0; i--) {
      const b = inl[i];
      if (!b.inlineFrags || b.style.pointerEvents === 'none') continue;
      for (const f of b.inlineFrags) if (lx >= f.x && lx < f.x + f.w && ly >= f.y && ly < f.y + f.h) { const el = this.elOf(b); if (el) return { el, box: b }; }
    }
    return null;
  }
  private deepestInline(_owner: Box, el: CElement, _lx: number, _ly: number) { return el; }

  /** elementFromPoint semantics. */
  elementFromPoint(x: number, y: number): CElement | null {
    const h = this.hitTest(x, y);
    return h?.el ?? null;
  }

  // ---------------- focus helpers ----------------
  isFocusable(el: CElement): boolean {
    if (this.deferred.size && el.isConnected && !el.computed) this.complete();
    if (!el.isConnected || !el.computed || el.computed.display === 'none' || el.computed.visibility === 'hidden') return false;
    if (isDisabled(el)) return false;
    if (!el.box && el.computed.display !== 'contents') return false;
    const ti = el.getAttribute('tabindex');
    if (ti != null && ti !== '' && !Number.isNaN(parseInt(ti, 10))) return true;
    return isNaturallyFocusable(el);
  }
  isTextField(el: CElement) { return isTextField(el); }
  fontOf(el: CElement) { return el.computed ? fontString(el.computed) : '16px sans-serif'; }

  start() {
    if (this.ready) return;
    this.ready = true;
    // (the first frame comes with the app's first content)
    this.needStyle = true; this.needLayout = true;
    const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
    if (ric) ric(() => this.comp.readyTiles(), { timeout: 100 });
  }
}


