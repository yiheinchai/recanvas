// Replaced elements: img, svg, canvas, form controls, iframe, video.

import { Box } from './box';
import { type Space, clampIntrinsic, resolveWidth, resolveHeight, clampW, clampH, bpW, bpH, lt, luCeil } from './layout';
import { fontString, metrics, measure, lineHeightPx, textGen, halfLeading } from './text';
import { viewRoot } from '../host';
import { controlParts } from '../css/sheet';
import type { CElement } from '../dom';
import type { ComputedStyle } from '../css/computed';

function intrinsicSize(b: Box): { w: number | null; h: number | null; ratio: number | null } {
  const el = b.el!;
  const s = b.style;
  switch (el.localName) {
    case 'img': {
      const im = el._img;
      if (im && im.bitmap && im.w) return { w: im.w, h: im.h, ratio: im.w / im.h };
      if (s.aspectRatio != null) return { w: null, h: null, ratio: s.aspectRatio };
      return { w: 0, h: 0, ratio: null };
    }
    case 'svg': {
      const vb = (el.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      const ratio = vb.length === 4 && vb[2] > 0 && vb[3] > 0 ? vb[2] / vb[3] : null;
      const aw = el.getAttribute('width'), ah = el.getAttribute('height');
      const w = aw && /^[\d.]+(px)?$/.test(aw) ? parseFloat(aw) : null;
      const h = ah && /^[\d.]+(px)?$/.test(ah) ? parseFloat(ah) : null;
      return { w, h, ratio: ratio ?? (w && h ? w / h : null) };
    }
    case 'canvas': return { w: parseInt(el.getAttribute('width') || '300', 10), h: parseInt(el.getAttribute('height') || '150', 10), ratio: null };
    case 'audio': return { w: 300, h: 54, ratio: null };
    case 'video': { const m = el as unknown as HTMLVideoElement; if (m.videoWidth && m.videoHeight) return { w: m.videoWidth, h: m.videoHeight, ratio: m.videoWidth / m.videoHeight }; return { w: 300, h: 150, ratio: 2 }; }
    case 'iframe': case 'object': case 'embed': return { w: 300, h: 150, ratio: null };
  }
  return { w: null, h: null, ratio: null };
}

const sizes = new Map<string, { w: number; h: number }>();
let parts: HTMLStyleElement | null = null, partCount = 0;
/** Let the page's rules for the parts of controls apply in the view's shadow root too. */
function shareParts() {
  if (partCount === controlParts.size) return;
  partCount = controlParts.size;
  if (!parts) { parts = document.createElement('style'); viewRoot().prepend(parts); }
  parts.textContent = [...controlParts].join('\n');
  sizes.clear();
}
/** The content size the browser gives a form control: measured on a real one with the same font, once for each kind. */
function measuredControl(el: CElement, s: ComputedStyle, font: string): { w: number; h: number } {
  shareParts();
  const ln = el.localName, attrs: [string, string][] = [];
  const attr = (k: string) => { const v = el.getAttribute(k); if (v != null) attrs.push([k, v]); };
  let label = '';
  if (ln === 'input') { attrs.push(['type', el.type]); attr('size'); if (/^(submit|reset|button)$/.test(el.type)) attr('value'); if (el.type === 'number' || /^(date|time|month|week|datetime-local)$/.test(el.type)) { attr('min'); attr('max'); attr('step'); if (el.type !== 'number' && el.value) attrs.push(['value', '2026-12-30']); } }
  else if (ln === 'textarea') { attr('rows'); attr('cols'); }
  else { attr('size'); attr('multiple'); label = el.options.map(o => o.textContent.replace(/\s+/g, ' ').trim()).join('\n'); }
  const lh = s.lineHeight === 'normal' ? 'normal' : `${lineHeightPx(s)}px`;
  const key = `${ln}|${attrs.join('|')}|${font}|${lh}|${s.letterSpacing}|${s.wordSpacing}|${s.appearance}|${s.fontVariantNumeric}|${s.textTransform}|${label}|${textGen}`;
  let r = sizes.get(key);
  if (r) return r;
  const c = document.createElement(ln);
  for (const [k, v] of attrs) c.setAttribute(k, v);
  if (ln === 'select') for (const t of label.split('\n')) { const o = document.createElement('option'); o.textContent = t; c.append(o); }
  c.style.cssText = `position:absolute;visibility:hidden;left:0;top:0;margin:0;padding:0;border:0;box-sizing:content-box;font:${font};line-height:${lh};letter-spacing:${s.letterSpacing}px;word-spacing:${s.wordSpacing}px;font-variant-numeric:${s.fontVariantNumeric};text-transform:${s.textTransform};appearance:${s.appearance};-webkit-appearance:${s.appearance}`;
  viewRoot().append(c);
  const b = c.getBoundingClientRect();
  c.remove();
  if (sizes.size > 400) sizes.clear();
  sizes.set(key, (r = { w: b.width, h: b.height }));
  return r;
}

/** Chromium date/time field text for the current locale (empty value shows the placeholder pattern). */
export function dateDisplay(value: string, type: string): { text: string; empty: boolean } {
  if (type !== 'date') return { text: value || '--:--', empty: !value };
  const parts = new Intl.DateTimeFormat(navigator.language, { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(Date.UTC(2000, 10, 22)));
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const text = parts.map(p => p.type === 'year' ? (m ? m[1] : 'yyyy') : p.type === 'month' ? (m ? m[2] : 'mm') : p.type === 'day' ? (m ? m[3] : 'dd') : p.value).join('');
  return { text, empty: !m };
}

function controlContentSize(b: Box): { w: number; h: number } {
  const el = b.el!;
  const s = b.style;
  const font = fontString(s);
  const m = metrics(font);
  const lh = s.lineHeight === 'normal' ? m.ascent + m.descent + m.lineGap : lineHeightPx(s);
  const t = el.localName === 'input' ? el.type : '';
  if (t === 'checkbox' || t === 'radio') return s.appearance === 'none' ? { w: 0, h: 0 } : measuredControl(el, s, font);
  if (t === 'color') return { w: 44, h: 23 };
  if (t === 'image') return { w: 0, h: 0 };
  if (/^(submit|reset|button)$/.test(t)) return { w: luCeil(measure(font, el.getAttribute('value') ?? (t === 'submit' ? 'Submit' : t === 'reset' ? 'Reset' : ''), s.letterSpacing)), h: lh };
  return measuredControl(el, s, font);
}

/** Min and max sizes keep the ratio of a picture that has neither a width nor a height (CSS 2.1, 10.4). */
function keepRatio(b: Box, w: number, h: number, ratio: number, limit: (w: number) => number, cbH: number | null): [number, number] {
  const pw = bpW(b), ph = bpH(b);
  if (w <= pw || h <= ph) return [w, h];
  const lw = limit(w), lh = clampH(b, h, cbH);
  const byW = (): [number, number] => [lw, clampH(b, (lw - pw) / ratio + ph, cbH)], byH = (): [number, number] => [limit((lh - ph) * ratio + pw), lh];
  if (lw !== w && lh !== h) {
    if ((lw < w) !== (lh < h)) return [lw, lh];
    return ((lw - pw) / (w - pw) <= (lh - ph) / (h - ph)) === lw < w ? byW() : byH();
  }
  return lw !== w ? byW() : lh !== h ? byH() : [w, h];
}

export function replacedIntrinsic(b: Box): { min: number; max: number } {
  const el = b.el!;
  const s = b.style;
  if (['input', 'textarea', 'select'].includes(el.localName)) {
    const c = controlContentSize(b);
    const w = s.boxSizing === 'border-box' ? c.w + bpW(b) : c.w + bpW(b);
    return { min: w, max: w };
  }
  const iz = intrinsicSize(b);
  let w = iz.w;
  const h = resolveHeight(b, s.height, null);
  const ratio = s.aspectRatio != null && !(s.aspectAuto && iz.ratio) ? s.aspectRatio : iz.ratio;
  if (h != null && ratio) w = (clampH(b, h, null) - bpH(b)) * ratio;
  else if (w != null && ratio && iz.h != null) w = keepRatio(b, w + bpW(b), iz.h + bpH(b), ratio, v => clampIntrinsic(b, v), null)[0] - bpW(b);
  if (w == null) w = el.localName === 'svg' ? 300 : 0;
  // percentage max-width makes min-content contribution zero for replaced elements
  const pctMax = typeof s.maxWidth === 'object' && s.maxWidth && 'pct' in s.maxWidth && s.maxWidth.pct > 0;
  const total = w + bpW(b);
  return { min: pctMax || (typeof s.width === 'object' && s.width && 'pct' in s.width && s.width.pct > 0) ? bpW(b) : total, max: total };
}

export function layoutReplaced(b: Box, space: Space) {
  const el = b.el!;
  const s = b.style;
  const cbW = space.cbW;
  const isControl = ['input', 'textarea', 'select'].includes(el.localName);
  let w: number | null = space.forcedW ?? resolveWidth(b, s.width, cbW);
  let h: number | null = space.forcedH ?? resolveHeight(b, s.height, space.cbH);
  if (isControl) {
    const c = controlContentSize(b);
    if (w == null) {
      w = c.w + bpW(b);
    }
    if (h == null) h = c.h + bpH(b);
    if (s.boxSizing === 'border-box' && s.height === 'auto') h = Math.max(h, c.h + bpH(b));
  } else {
    const iz = intrinsicSize(b);
    const ratio = s.aspectRatio != null && !(s.aspectAuto && iz.ratio) ? s.aspectRatio : iz.ratio;
    if (w == null && h == null) {
      if (iz.w != null) w = iz.w + bpW(b);
      else if (ratio && iz.h != null) w = iz.h * ratio + bpW(b);
      else if (ratio) w = cbW - b.ml - b.mr;
      else w = (el.localName === 'svg' ? 300 : 0) + bpW(b);
      if (iz.h != null && !(iz.w == null && ratio)) h = iz.h + bpH(b);
      else if (ratio) h = Math.max(0, w - bpW(b)) / ratio + bpH(b);
      else h = (el.localName === 'svg' ? 150 : 0) + bpH(b);
      if (ratio) [w, h] = keepRatio(b, w, h, ratio, v => clampW(b, v, cbW), space.cbH);
    } else if (w == null) {
      w = ratio ? (clampH(b, h!, space.cbH) - bpH(b)) * ratio + bpW(b) : (iz.w ?? (el.localName === 'svg' ? 300 : 0)) + bpW(b);
    } else if (h == null) {
      const cw = space.forcedW == null ? clampW(b, w, cbW) : w;
      h = ratio ? (cw - bpW(b)) / ratio + bpH(b) : (iz.h ?? (el.localName === 'svg' ? 150 : 0)) + bpH(b);
    }
  }
  if (space.forcedW == null) w = clampW(b, w!, cbW);
  if (space.forcedH == null) h = clampH(b, h!, space.cbH);
  b.w = lt(w!); b.h = lt(h!);
  // baseline: controls have a text baseline; images/svg use the bottom margin edge
  if (el.localName === 'input' && s.appearance !== 'none' && /^(checkbox|radio|range|color)$/.test(el.type)) b.baseline = b.h - (el.type === 'color' ? 6 : 0); // (the bottom of the box, not of its margin)
  else if (isControl && !(el.type === 'checkbox' || el.type === 'radio')) {
    const m = metrics(fontString(s));
    const lh = el.localName === 'select' || s.lineHeight === 'normal' ? m.ascent + m.descent + m.lineGap : lineHeightPx(s);
    const inner = b.h - bpH(b);
    const top = b.bt + b.pt + (el.localName === 'textarea' ? 0 : (inner - lh) / 2);
    b.baseline = top + m.ascent + halfLeading(lh, m);
  } else b.baseline = null;
}
