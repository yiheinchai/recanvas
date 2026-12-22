// Color parsing and conversion (sRGB / oklab / oklch / color-mix) for gradients and blending.

import { splitComma, splitWS } from '../css/values';

export type RGBA = [number, number, number, number]; // sRGB 0..1, alpha 0..1

const normCanvas = new OffscreenCanvas(1, 1).getContext('2d')!;
const cache = new Map<string, RGBA | null>();

function clamp01(v: number) { return v < 0 ? 0 : v > 1 ? 1 : v; }
function srgbToLinear(c: number) { const a = Math.abs(c); return a <= 0.04045 ? c / 12.92 : Math.sign(c) * Math.pow((a + 0.055) / 1.055, 2.4); }
function linearToSrgb(c: number) { const a = Math.abs(c); return a <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.pow(a, 1 / 2.4) - 0.055); }

export function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
  return [linearToSrgb(r), linearToSrgb(g), linearToSrgb(bb)];
}
export function srgbToOklab(r: number, g: number, b: number): [number, number, number] {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s, 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s];
}

function num(t: string, pctScale = 1): number {
  t = t.trim();
  if (t === 'none') return 0;
  if (t.endsWith('%')) return (parseFloat(t) / 100) * pctScale;
  if (t.endsWith('deg')) return parseFloat(t);
  if (t.endsWith('turn')) return parseFloat(t) * 360;
  if (t.endsWith('rad')) return (parseFloat(t) * 180) / Math.PI;
  return parseFloat(t);
}

function fnArgs(s: string): { comps: string[]; alpha: string | null } {
  const inner = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'));
  let comps: string[]; let alpha: string | null = null;
  if (inner.includes(',')) { comps = splitComma(inner); if (comps.length === 4) alpha = comps.pop()!; }
  else {
    const sl = inner.split('/');
    comps = splitWS(sl[0]);
    if (sl[1]) alpha = sl[1].trim();
  }
  return { comps, alpha };
}

export function parseColor(input: string): RGBA | null {
  const key = input;
  if (cache.has(key)) return cache.get(key)!;
  const r = parseColorUncached(input.trim());
  cache.set(key, r);
  return r;
}

function parseColorUncached(s: string): RGBA | null {
  const l = s.toLowerCase();
  if (l === 'transparent') return [0, 0, 0, 0];
  if (l.startsWith('oklch(')) {
    const { comps, alpha } = fnArgs(l);
    if (comps.length < 3) return null;
    const L = num(comps[0], 1), C = num(comps[1], 0.4), H = num(comps[2]);
    const [r, g, b] = oklabToSrgb(L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180));
    return [r, g, b, alpha == null ? 1 : num(alpha, 1)];
  }
  if (l.startsWith('oklab(')) {
    const { comps, alpha } = fnArgs(l);
    if (comps.length < 3) return null;
    const [r, g, b] = oklabToSrgb(num(comps[0], 1), num(comps[1], 0.4), num(comps[2], 0.4));
    return [r, g, b, alpha == null ? 1 : num(alpha, 1)];
  }
  if (l.startsWith('color-mix(')) return parseColorMix(s);
  if (l.startsWith('rgb') && !/\(\s*from\s/.test(l)) {
    const { comps, alpha } = fnArgs(l);
    if (comps.length < 3) return null;
    return [num(comps[0], 255) / 255, num(comps[1], 255) / 255, num(comps[2], 255) / 255, alpha == null ? 1 : num(alpha, 1)];
  }
  if (l.startsWith('#')) {
    let h = l.slice(1);
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    const v = parseInt(h, 16);
    if (h.length === 6) return [((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255, 1];
    if (h.length === 8) return [((v >>> 24) & 255) / 255, ((v >> 16) & 255) / 255, ((v >> 8) & 255) / 255, (v & 255) / 255];
    return null;
  }
  // hsl, named colors etc: let canvas normalise to #rrggbb / rgba()
  normCanvas.fillStyle = '#010203';
  normCanvas.fillStyle = s;
  const n = normCanvas.fillStyle as string;
  if (n === '#010203' && l !== '#010203') return null;
  if (n.startsWith('#') || n.startsWith('rgb')) return parseColorUncached(n);
  if (n.startsWith('oklch') || n.startsWith('oklab')) return parseColorUncached(n);
  const c = /^color\(srgb (\S+) (\S+) (\S+?)(?:\s*\/\s*(\S+?))?\)$/.exec(n);
  if (c) return [num(c[1]), num(c[2]), num(c[3]), c[4] ? num(c[4]) : 1];
  // any other space: painted, and read back
  normCanvas.clearRect(0, 0, 1, 1); normCanvas.fillRect(0, 0, 1, 1);
  const d = normCanvas.getImageData(0, 0, 1, 1).data;
  return [d[0] / 255, d[1] / 255, d[2] / 255, d[3] / 255];
}

function parseColorMix(s: string): RGBA | null {
  const inner = s.slice(s.indexOf('(') + 1, s.lastIndexOf(')'));
  let parts = splitComma(inner);
  // the interpolation space is optional (defaults to oklab)
  let space = 'oklab';
  if (/^in\s/i.test(parts[0].trim())) space = parts[0].trim().replace(/^in\s+/i, '').toLowerCase().split(/\s+/)[0];
  else parts = ['', ...parts];
  const parse = (p: string): { c: RGBA | null; pct: number | null } => {
    const toks = splitWS(p);
    let pct: number | null = null;
    const rest: string[] = [];
    for (const t of toks) if (/^[\d.]+%$/.test(t)) pct = parseFloat(t) / 100; else rest.push(t);
    return { c: parseColor(rest.join(' ')), pct };
  };
  const a = parse(parts[1]), b = parse(parts[2]);
  if (!a.c || !b.c) return null;
  let p1 = a.pct, p2 = b.pct;
  if (p1 == null && p2 == null) { p1 = 0.5; p2 = 0.5; }
  else if (p1 == null) p1 = 1 - p2!;
  else if (p2 == null) p2 = 1 - p1;
  const sum = p1 + p2!;
  let alphaMult = 1;
  if (sum < 1) alphaMult = sum;
  const t = p2! / sum;
  return mix(a.c, b.c, t, space, alphaMult);
}

/** Interpolate (premultiplied) between two colours in `space` at t (0 → a, 1 → b). */
export function mix(a: RGBA, b: RGBA, t: number, space: string, alphaMult = 1): RGBA {
  const alpha = a[3] * (1 - t) + b[3] * t;
  let out: [number, number, number];
  // missing components / transparent: premultiplied interpolation
  if (space === 'srgb' || space === 'srgb-linear') {
    const ca = [a[0] * a[3], a[1] * a[3], a[2] * a[3]], cb = [b[0] * b[3], b[1] * b[3], b[2] * b[3]];
    out = [0, 1, 2].map(i => (ca[i] * (1 - t) + cb[i] * t) / (alpha || 1)) as [number, number, number];
  } else if (space === 'oklch' || space === 'lch' || space === 'hsl') {
    const la = srgbToOklab(a[0], a[1], a[2]), lb = srgbToOklab(b[0], b[1], b[2]);
    const ca = Math.hypot(la[1], la[2]), cb = Math.hypot(lb[1], lb[2]);
    let ha = (Math.atan2(la[2], la[1]) * 180) / Math.PI, hb = (Math.atan2(lb[2], lb[1]) * 180) / Math.PI;
    // powerless hue for achromatic / fully transparent colours
    const aPowerless = ca < 1e-4 || a[3] === 0, bPowerless = cb < 1e-4 || b[3] === 0;
    if (aPowerless && !bPowerless) ha = hb; else if (bPowerless && !aPowerless) hb = ha;
    let dh = hb - ha; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
    const Lp = (la[0] * a[3] * (1 - t) + lb[0] * b[3] * t) / (alpha || 1);
    const Ca = a[3] === 0 ? cb : ca, Cb = b[3] === 0 ? ca : cb;
    const Cp = (Ca * a[3] * (1 - t) + Cb * b[3] * t) / (alpha || 1);
    const La = a[3] === 0 ? lb[0] : la[0], Lb = b[3] === 0 ? la[0] : lb[0];
    const L = a[3] === 0 || b[3] === 0 ? La * (1 - t) + Lb * t : Lp;
    const h = ((ha + dh * t) * Math.PI) / 180;
    out = oklabToSrgb(L, Cp * Math.cos(h), Cp * Math.sin(h));
  } else {
    // oklab (default for modern syntax) / lab
    const la = srgbToOklab(a[0], a[1], a[2]), lb = srgbToOklab(b[0], b[1], b[2]);
    const p = [0, 1, 2].map(i => (la[i] * a[3] * (1 - t) + lb[i] * b[3] * t) / (alpha || 1));
    out = oklabToSrgb(p[0], p[1], p[2]);
  }
  return [clamp01(out[0]), clamp01(out[1]), clamp01(out[2]), alpha * alphaMult];
}

export function rgbaString(c: RGBA): string {
  const r = Math.round(clamp01(c[0]) * 255), g = Math.round(clamp01(c[1]) * 255), b = Math.round(clamp01(c[2]) * 255);
  return c[3] >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${Math.round(c[3] * 1000) / 1000})`;
}

export function isTransparent(color: string): boolean {
  if (color === 'transparent' || color === 'rgba(0, 0, 0, 0)') return true;
  const c = parseColor(color);
  return !!c && c[3] === 0;
}

export function isLegacy(color: string): boolean {
  const l = color.trim().toLowerCase();
  return !(l.startsWith('oklch') || l.startsWith('oklab') || l.startsWith('lab(') || l.startsWith('lch(') || l.startsWith('color(') || l.startsWith('color-mix'));
}
