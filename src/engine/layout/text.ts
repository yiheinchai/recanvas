// Font strings, metrics, measurement and line-break opportunities.

import type { ComputedStyle } from '../css/computed';
import { isShared } from '../css/cascade';
import { fontUnits, splitComma } from '../css/values';
import { unq } from '../raster/ops';
import { viewRoot } from '../host';
import { pixel } from '../viewport';

const measureCanvas = new OffscreenCanvas(4, 4);
export const mctx = measureCanvas.getContext('2d')!;
/** The measuring context's current font and spacing (null: not known). */
let mFont: string | null = null, mLs: number | null = null, mWs: number | null = null;

let faceCount = 0;
/** Style sheets came or went: were font faces added or removed? What was measured, and which fonts were found, is stale then. */
export function facesChanged(): boolean {
  let n = 0;
  try { n = document.fonts.size; } catch { /* no font set */ }
  if (n === faceCount) return false;
  faceCount = n;
  loadedFonts.clear(); pendingLoads.clear(); mFont = null;
  clearTextCaches();
  return true;
}
let fontListener: (() => void) | null = null;
export function onFontLoaded(fn: () => void) {
  fontListener = fn;
  // (a font asked for elsewhere, such as at startup, that arrives after text was measured with a fallback)
  try { document.fonts.addEventListener('loadingdone', e => { if ((e as FontFaceSetLoadEvent).fontfaces.length) { mFont = null; loadedFonts.clear(); fn(); } }); } catch { /* no font events */ }
}

const fontStrings = new WeakMap<ComputedStyle, string>();
export function fontString(cs: ComputedStyle): string {
  if (!isShared(cs)) return makeFontString(cs);
  let f = fontStrings.get(cs);
  if (f === undefined) { f = makeFontString(cs); fontStrings.set(cs, f); }
  return f;
}
function makeFontString(cs: ComputedStyle): string {
  const style = cs.fontStyle === 'normal' ? '' : cs.fontStyle.startsWith('oblique') ? 'oblique ' : 'italic ';
  const stretch = cs.fontStretch !== 'normal' && /^(ultra-|extra-|semi-)?(condensed|expanded)$/.test(cs.fontStretch) ? cs.fontStretch + ' ' : '';
  return `${style}${cs.fontVariantCaps === 'normal' ? '' : 'small-caps '}${cs.fontWeight} ${stretch}${cs.fontSize}px ${cs.fontFamily}${cs.fontVariantNumeric.includes('tabular-nums') || /["']tnum["']\s*(1|on)?\s*(,|$)/.test(cs.fontFeatureSettings) ? TABULAR : ''}`;
}

/** Canvas has no font-variant-numeric. A font string that ends with this comment (which the browser skips) asks for digits of one width. */
const TABULAR = ' /*tnum*/';
/** The font without that request. */
export const plainFont = (font: string) => (font.endsWith(TABULAR) ? font.slice(0, -TABULAR.length) : font);
const digitWidths = new Map<string, number>();
/** The width of a digit in the font's tabular figures, or 0 when its digits have that width anyway. */
function digitWidth(font: string): number {
  let w = digitWidths.get(font);
  if (w !== undefined) return w;
  const plain = font.slice(0, -TABULAR.length);
  const e = document.createElement('span');
  e.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${plain.replace(/[\d.]+px/, '1000px')};font-variant-numeric:tabular-nums`;
  viewRoot().append(e);
  const wide = (t: string) => { e.textContent = t; return e.getBoundingClientRect().width * sizeOf(font) / 1000; };
  w = wide('0');
  // (a font without tabular figures leaves its digits as they are)
  let same = Math.abs(wide('1') - w) >= 0.02;
  e.remove();
  if (!same) { same = true; for (let d = 0; d < 10 && same; d++) same = Math.abs(measure(plain, String(d)) - w) < 0.02; }
  if (same) w = 0;
  digitWidths.set(font, w);
  return w;
}
/** The pieces to draw `text` in when its digits are to have one width, each with its offset. Null: as it is. */
export function tabularPieces(font: string, text: string, ls = 0, ws = 0): [string, number][] | null {
  if (!font.endsWith(TABULAR) || !/\d/.test(text)) return null;
  const w = digitWidth(font);
  if (!w) return null;
  const plain = font.slice(0, -TABULAR.length), out: [string, number][] = [];
  let x = 0;
  for (const p of text.match(/\d|\D+/g)!) {
    if (/^\d$/.test(p)) { out.push([p, x + (w - measure(plain, p)) / 2]); x += w + ls; } else { out.push([p, x]); x += measure(plain, p, ls, ws); }
  }
  out.push(['', x]);
  return out;
}

export interface FontMetrics { ascent: number; descent: number; xHeight: number; lineGap: number; font: string }
const metricsCache = new Map<string, FontMetrics>();
const widthCache = new Map<string, Map<string, number>>();
const pendingLoads = new Set<string>();
const loading = new Set<Promise<unknown>>();
/** Resolves when the web fonts asked for so far have loaded (null: none is loading). */
export function fontsLoading(): Promise<unknown> | null { return loading.size ? Promise.all(loading) : null; }

const familySets = new Map<string, Set<string>>();
/** The families a font string names, in lower case. */
function familiesOf(font: string): Set<string> {
  const list = plainFont(font).replace(/^.*?[\d.]+px\s*/, '');
  let s = familySets.get(list);
  if (!s) familySets.set(list, s = new Set(splitComma(list).map(f => unq(f).toLowerCase())));
  return s;
}
/** Faces that may still load without a word: with font-display: swap (or once its block time is over) Safari calls a face
 * failed as long as its file is on the way, and then loaded, without an event. */
const watched = new Map<FontFace, number>();
let watchTimer = 0;
function watch(f: FontFace) {
  if (watched.has(f)) return;
  watched.set(f, performance.now());
  if (!watchTimer) watchTimer = setTimeout(look, 50) as unknown as number;
}
function look() {
  watchTimer = 0;
  let come = false, wait = 0;
  const now = performance.now();
  for (const [f, since] of watched) {
    if (since < 0) continue;
    if (f.status === 'loaded') { watched.delete(f); come = true; } else if (now - since > 60_000) watched.set(f, -1);
    else wait = Math.max(wait, Math.min(1000, 50 + (now - since) / 10));
  }
  if (come) { mFont = null; loadedFonts.clear(); clearTextCaches(); fontListener?.(); }
  if (wait) watchTimer = setTimeout(look, wait) as unknown as number;
}
const loadedFonts = new Set<string>();
function ensureLoaded(font: string) {
  // (whether a face is loaded does not depend on the size, and asking is slow)
  const face = font.replace(/[\d.]+px /, '16px ');
  if (pendingLoads.has(font) || loadedFonts.has(face)) return;
  // (Safari's `check` says yes for a face with font-display: swap that has yet to load, and it sends no event when it
  // has: the faces themselves tell)
  let ok = true;
  const had = new Set<FontFace>();
  try {
    const families = familiesOf(font);
    for (const f of document.fonts as unknown as Iterable<FontFace>) {
      if (!families.has(unq(f.family).toLowerCase())) continue;
      if (f.status === 'loaded') had.add(f); else if (f.status !== 'error') ok = false; else watch(f);
    }
    ok &&= document.fonts.check(face);
  } catch { ok = true; }
  if (ok) { loadedFonts.add(face); return; }
  pendingLoads.add(font);
  const p: Promise<unknown> = document.fonts.load(font).then(faces => {
    // (what is left to load are other blocks of characters)
    if (faces.length && faces.every(f => had.has(f))) { pendingLoads.delete(font); loadedFonts.add(face); return; }
    if (faces.length) pendingLoads.delete(font);
    if (faces.length) {
      mFont = null;
      metricsCache.delete(font); gaps.clear(); digitWidths.clear();
      widthCache.delete(font);
      textGen++;
      for (const k of [...widthCache.keys()]) if (k.startsWith(font + '|')) widthCache.delete(k);
      fontListener?.();
    }
  }).catch(() => { /* ignore */ }).finally(() => {
    loading.delete(p);
    try { const fams = familiesOf(font); for (const f of document.fonts as unknown as Iterable<FontFace>) if (f.status !== 'loaded' && f.status !== 'unloaded' && fams.has(unq(f.family).toLowerCase())) watch(f); } catch { /* no font set */ }
  });
  loading.add(p);
}

/** Bumped when a font loads: what was measured before is stale. */
export let textGen = 0;
export function clearTextCaches() { metricsCache.clear(); widthCache.clear(); units.clear(); gaps.clear(); digitWidths.clear(); textGen++; }

const sizeOf = (font: string) => parseFloat(/([\d.]+)px/.exec(font)?.[1] ?? '0');
const gaps = new Map<string, number>();
let probe: HTMLElement | null = null;
/** The gap a font asks for between lines, over its size. Canvas does not tell, so a line of text in the page is measured. */
function gapRatio(font: string): number {
  const face = font.replace(/[\d.]+px/, '1000px');
  let g = gaps.get(face);
  if (g !== undefined) return g;
  if (!probe) { probe = document.createElement('div'); probe.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;contain:layout style;white-space:nowrap'; probe.textContent = 'x'; }
  const f = mctx.font;
  mctx.font = face;
  const t = mctx.measureText('x');
  mctx.font = f;
  probe.style.font = face;
  viewRoot().append(probe);
  g = Math.max(0, (probe.getBoundingClientRect().height - t.fontBoundingBoxAscent - t.fontBoundingBoxDescent) / 1000);
  probe.remove();
  if (g < 0.002) g = 0;
  gaps.set(face, g);
  return g;
}

export function metrics(font: string): FontMetrics {
  let m = metricsCache.get(font);
  if (m) return m;
  ensureLoaded(font);
  // (Chrome rounds them to whole device pixels: a font of the size in those is measured, then)
  const u = wholeBaselines() ? pixel() : 1;
  const own = font;
  if (u !== 1) font = font.replace(/([\d.]+)px/, (_m, n: string) => `${Number(n) / u}px`);
  mctx.font = font; mctx.fontKerning = 'normal';
  mctx.letterSpacing = '0px';
  const t = mctx.measureText('x');
  // the font's own x-height (OS/2 sxHeight, as layout uses for vertical-align: middle and the ex unit): letter-spacing
  // of 1ex widens the text by exactly that; the glyph's ink box is only whole pixels
  mctx.letterSpacing = '1ex';
  const xh = mctx.measureText('x').width - t.width;
  mctx.letterSpacing = '0px';
  mFont = font; mLs = 0;
  m = { ascent: t.fontBoundingBoxAscent * u, descent: t.fontBoundingBoxDescent * u, xHeight: (xh > 0 ? xh : t.actualBoundingBoxAscent) * u, lineGap: Math.round(gapRatio(font) * sizeOf(font)) * u, font: own };
  metricsCache.set(own, m);
  return m;
}

const units = new Map<string, number>();
/** The width of a zero (`ch`) or the x-height (`ex`) of a style's font: letter-spacing in that unit widens a letter by it. */
fontUnits.of = (cs, unit) => {
  const font = makeFontString(cs), k = unit + font;
  let v = units.get(k);
  if (v === undefined) {
    ensureLoaded(font);
    mctx.font = font; mctx.letterSpacing = '0px';
    const w = mctx.measureText('x').width;
    mctx.letterSpacing = `100${unit}`;
    v = (mctx.measureText('x').width - w) / 100;
    if (!(v > 0)) { mctx.letterSpacing = '0px'; v = unit === 'ch' ? mctx.measureText('0').width : metrics(font).xHeight; }
    mctx.letterSpacing = '0px'; mFont = ''; mLs = 0;
    units.set(k, v);
  }
  return v;
};

const ratioCache = new Map<string, [number, number]>();
/** Unrounded ascent/descent (px) for `font`, derived from metrics at a large size. */
export function floatMetrics(font: string): { ascent: number; descent: number } {
  const m = /(\d+(?:\.\d+)?)px/.exec(font);
  if (!m) { const r = metrics(font); return { ascent: r.ascent, descent: r.descent }; }
  const size = parseFloat(m[1]);
  const key = font.replace(m[0], 'S');
  let r = ratioCache.get(key);
  if (!r) {
    const big = metrics(font.replace(m[0], '2000px'));
    r = [big.ascent / 2000, big.descent / 2000];
    ratioCache.set(key, r);
  }
  return { ascent: r[0] * size, descent: r[1] * size };
}

let whole: boolean | null = null;
/** Chrome puts baselines on whole pixels of the line, WebKit where they fall. */
function wholeBaselines(): boolean {
  if (whole === null) {
    const d = document.createElement('div'), i = document.createElement('i');
    d.style.cssText = 'all:initial;position:absolute;visibility:hidden;font:14px/19.6px Arial,sans-serif;white-space:nowrap';
    i.style.cssText = 'all:initial;display:inline-block';
    d.append('H', i); viewRoot().append(d);
    const y = (i.getBoundingClientRect().bottom - d.getBoundingClientRect().top) / pixel();
    d.remove();
    whole = Math.abs(y - Math.round(y)) < 0.05;
  }
  return whole;
}
/** What a line's height adds above its text. */
export function halfLeading(lh: number, m: { ascent: number; descent: number }): number {
  const h = (lh - m.ascent - m.descent) / 2;
  if (wholeBaselines()) { const u = pixel(); return Math.floor(h / u + 1e-6) * u; }
  return h >= 0 ? Math.floor(h * 64 + 1e-7) / 64 : Math.ceil(h * 64 - 1e-7) / 64;
}

/** Chrome's integer ascent (Linux, subpixel positioning): a rounded-down descent borrows 1px from the ascent. */
export function chromeIntAscent(font: string): number {
  const f = floatMetrics(font);
  const u = pixel();
  let a = Math.round(f.ascent / u);
  const d = Math.round(f.descent / u);
  if (d < f.descent / u && a >= 1) a -= 1;
  return a * u;
}

export function measure(font: string, text: string, letterSpacing = 0, wordSpacing = 0): number {
  if (!text) return 0;
  const key = letterSpacing || wordSpacing ? `${font}|${letterSpacing}|${wordSpacing}` : font;
  let c = widthCache.get(key);
  if (!c) { c = new Map(); widthCache.set(key, c); }
  let w = c.get(text);
  if (w === undefined) {
    const parts = tabularPieces(font, text, letterSpacing, wordSpacing);
    if (parts) { w = parts[parts.length - 1][1]; c.set(text, w); return w; }
    ensureLoaded(font);
    // (setting the context's font parses it: only when it changes)
    if (mFont !== font) { mctx.font = font; mctx.fontKerning = 'normal'; mFont = font; }
    if (mLs !== letterSpacing) { mctx.letterSpacing = letterSpacing ? `${letterSpacing}px` : '0px'; mLs = letterSpacing; }
    if (mWs !== wordSpacing) { mctx.wordSpacing = wordSpacing ? `${wordSpacing}px` : '0px'; mWs = wordSpacing; }
    w = mctx.measureText(text).width;
    if (c.size > 300000) c.clear();
    c.set(text, w);
  }
  return w;
}

/** As measure, with the fonts as they are now, whatever was measured before. */
export function measureNow(font: string, text: string, letterSpacing: number): number {
  mctx.font = '1px serif'; mctx.font = font; mctx.fontKerning = 'normal'; mctx.letterSpacing = `${letterSpacing}px`; mctx.wordSpacing = '0px';
  mFont = null; mLs = null; mWs = null;
  return mctx.measureText(text).width;
}

/** Quantize to LayoutUnit (1/64 px), as Blink does. */
export function lu(v: number) { return Math.floor(v * 64 + 1e-6) / 64; }
export function luRound(v: number) { return Math.round(v * 64) / 64; }

export function lineHeightPx(cs: ComputedStyle): number {
  const lh = cs.lineHeight;
  if (lh === 'normal') { const m = metrics(fontString(cs)); return m.ascent + m.descent + m.lineGap; }
  if (typeof lh === 'number') return luRound(lh);
  // (a number times the font size is rounded down to 1/64 px, a length to the nearest)
  return Math.floor(lh.num * cs.fontSize * 64 + 1e-6) / 64;
}

export function applyTextTransform(t: string, tt: string): string {
  switch (tt) {
    case 'uppercase': return t.toUpperCase();
    case 'lowercase': return t.toLowerCase();
    case 'capitalize': return t.replace(/(^|[\s\-–—(["'“‘/])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase());
  }
  return t;
}

const CJK = /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;
const BREAK_AFTER = new Set(['-', '\u2010', '\u2013', '?', '\u2026', '\u200b', '\u00ad']);

/**
 * Returns indices i such that a line may break between text[i-1] and text[i]
 * (spaces handled by caller). Simplified UAX#14 matching Chromium for common text.
 */
export function breakOpportunities(text: string, wordBreak: string): Set<number> {
  const out = new Set<number>();
  for (let i = 1; i < text.length; i++) {
    const a = text[i - 1], b = text[i];
    if (a === ' ' || b === ' ' || a === '\n' || b === '\n') continue;
    if (wordBreak === 'break-all') { if (!isLowSurrogate(b)) out.add(i); continue; }
    if (BREAK_AFTER.has(a) && !BREAK_AFTER.has(b) && !/[\s,.;:!?)\]}]/.test(b)) {
      // "-" preceded by whitespace or at start (a sign) is not a break opportunity
      if (a === '-' && (i < 2 || text[i - 2] === ' ' || text[i - 2] === '(')) continue;
      out.add(i);
      continue;
    }
    if (a === '\u2014' && b !== '\u2014') { out.add(i); continue; }
    if (b === '\u2014' && a !== '\u2014') { out.add(i); continue; }
    if ((CJK.test(a) || CJK.test(b)) && !/[、。，．）」』】〉》,.)!?:;]/.test(b) && !/[（「『【〈《(]/.test(a)) out.add(i);
  }
  return out;
}
function isLowSurrogate(c: string) { const k = c.charCodeAt(0); return k >= 0xdc00 && k <= 0xdfff; }

let segmenter: Intl.Segmenter | null = null;
export function graphemes(s: string): string[] {
  segmenter ||= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  return [...segmenter.segment(s)].map(x => x.segment);
}
