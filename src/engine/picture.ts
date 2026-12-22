// Which file an <img> shows: its `src`, or the best of its `srcset` or of the <source> elements of its <picture>.

import type { CElement } from './dom';
import { parseLen, resolveLen } from './css/values';

interface Candidate { url: string; w: number; x: number }
/** The candidates of a `srcset`: a URL ends at white space (it may hold commas), its descriptor at a comma. */
export function parseSrcset(s: string): Candidate[] {
  const out: Candidate[] = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /[\s,]/.test(s[i])) i++;
    const from = i;
    while (i < s.length && !/\s/.test(s[i])) i++;
    let url = s.slice(from, i), d = '';
    if (!url) break;
    if (url.endsWith(',')) url = url.replace(/,+$/, '');
    else { const at = i; let deep = 0; while (i < s.length && (deep || s[i] !== ',')) { if (s[i] === '(') deep++; else if (s[i] === ')') deep--; i++; } d = s.slice(at, i).trim(); }
    let w = 0, x = 0, ok = true;
    for (const t of d ? d.split(/\s+/) : []) { const m = /^(\d*\.?\d+)([wxh])$/.exec(t); if (!m) ok = false; else if (m[2] === 'w') w = +m[1]; else if (m[2] === 'x') x = +m[1]; }
    if (ok) out.push({ url, w, x: x || (w ? 0 : 1) });
  }
  return out;
}

const apple = typeof navigator !== 'undefined' && navigator.vendor.startsWith('Apple');
const canShow = (type: string) => /^image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml|bmp|x-icon|apng)$/i.test(type) || (apple && /^image\/(jxl|heic|jp2|tiff)$/i.test(type));
function widthOf(sizes: string | null): number {
  const ctx = { fontSize: 16, rootFontSize: 16, vw: innerWidth, vh: innerHeight };
  for (const part of (sizes ?? '').match(/(?:[^,(]|\((?:[^()]|\([^()]*\))*\))+/g) ?? []) {
    const m = /^(.*?)\s*((?:calc|min|max|clamp)\(.*\)|[^\s()]+)$/i.exec(part.trim());
    if (!m || (m[1] && !matchMedia(m[1]).matches)) continue;
    const l = parseLen(m[2], ctx, true);
    if (l != null) return resolveLen(l, innerWidth);
  }
  return innerWidth;
}
function best(list: Candidate[], sizes: string | null, dpr: number): { url: string; x: number } | null {
  if (!list.length) return null;
  const wide = list.some(c => c.w) ? Math.max(widthOf(sizes), 1e-3) : 0;
  const by = list.map(c => ({ url: c.url, x: c.w ? c.w / wide : c.x })).sort((a, b) => a.x - b.x);
  // (Chromium takes the largest it already has)
  if (!apple) for (let i = by.length - 1; i >= 0; i--) if (by[i].url.startsWith('data:')) return by[i];
  return by.find(c => c.x >= dpr) ?? by[by.length - 1];
}

export const hasSources = (el: CElement) => el.hasAttribute('srcset') || el.parentNode?.localName === 'picture';
/** The address of the picture `el` shows, and how many of its pixels make one CSS pixel. */
export function pickImage(el: CElement, dpr = devicePixelRatio): { url: string; x: number } | null {
  const p = el.parentNode;
  if (p?.localName === 'picture') for (const s of p.childNodes as CElement[]) {
    if (s === el) break;
    if (s.localName !== 'source') continue;
    const type = s.getAttribute('type'), media = s.getAttribute('media');
    if ((type && !canShow(type.trim())) || (media && !matchMedia(media).matches)) continue;
    const b = best(parseSrcset(s.getAttribute('srcset') ?? ''), s.getAttribute('sizes'), dpr);
    if (b) return b;
  }
  const list = parseSrcset(el.getAttribute('srcset') ?? ''), src = el.getAttribute('src');
  if (src && !list.some(c => c.w || c.x === 1)) list.push({ url: src, w: 0, x: 1 });
  return best(list, el.getAttribute('sizes'), dpr);
}
