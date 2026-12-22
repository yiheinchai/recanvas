// The faces of form controls (tick boxes, sliders, bars, arrows), as Chromium draws them.

type Ctx = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
export interface Face { accent: string; disabled: boolean; dark: boolean }

const line = (f: Face) => (f.disabled ? (f.dark ? 'rgba(133,133,133,0.3)' : 'rgba(118,118,118,0.3)') : f.dark ? '#858585' : '#767676');
const field = (f: Face) => (f.disabled ? (f.dark ? 'rgba(59,59,59,0.3)' : 'rgba(239,239,239,0.3)') : f.dark ? '#3b3b3b' : '#fff');
const on = (f: Face) => (f.disabled ? (f.dark ? '#757575' : '#cbcbcb') : f.accent);
/** Black or white, whichever shows on `c`. */
function over(c: string): string {
  const m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(c) ?? null, h = /^#(..)(..)(..)/.exec(c);
  const [r, g, b] = m ? [+m[1], +m[2], +m[3]] : h ? [parseInt(h[1], 16), parseInt(h[2], 16), parseInt(h[3], 16)] : [0, 0, 0];
  const l = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * l(r) + 0.7152 * l(g) + 0.0722 * l(b) > 0.4 ? '#000' : '#fff';
}

export function checkbox(c: Ctx, x: number, y: number, s: number, checked: boolean, some: boolean, f: Face) {
  const r = 2 * s / 13;
  c.beginPath();
  if (checked || some) {
    c.roundRect(x, y, s, s, r); c.fillStyle = on(f); c.fill();
    const mark = f.disabled ? 'rgba(255,255,255,0.6)' : over(f.accent);
    c.beginPath();
    if (some) { c.roundRect(x + s * 0.2, y + s * 0.43, s * 0.6, s * 0.14, s * 0.05); c.fillStyle = mark; c.fill(); return; }
    c.moveTo(x + s * 0.2, y + s * 0.5); c.lineTo(x + s * 0.4, y + s * 0.7); c.lineTo(x + s * 0.8, y + s * 0.2);
    c.strokeStyle = mark; c.lineWidth = s * 0.16; c.stroke();
    return;
  }
  c.roundRect(x + 0.5, y + 0.5, s - 1, s - 1, Math.max(0, r - 0.5));
  c.fillStyle = field(f); c.fill(); c.strokeStyle = line(f); c.lineWidth = 1; c.stroke();
}
export function radio(c: Ctx, x: number, y: number, s: number, checked: boolean, f: Face) {
  c.beginPath(); c.arc(x + s / 2, y + s / 2, s / 2 - 0.5, 0, 7);
  c.fillStyle = field(f); c.fill(); c.strokeStyle = checked && !f.disabled ? f.accent : line(f); c.lineWidth = 1; c.stroke();
  if (checked) { c.beginPath(); c.arc(x + s / 2, y + s / 2, s * 0.3, 0, 7); c.fillStyle = on(f); c.fill(); }
}
function bar(c: Ctx, x: number, y: number, w: number, h: number, part: number, fill: string, edge: string, back: string) {
  c.save();
  c.beginPath(); c.roundRect(x, y, w, h, h / 2); c.fillStyle = back; c.fill();
  if (part > 0) { c.save(); c.beginPath(); c.rect(x, y, part, h); c.clip(); c.beginPath(); c.roundRect(x, y, w, h, h / 2); c.fillStyle = fill; c.fill(); c.restore(); }
  c.beginPath(); c.roundRect(x + 0.5, y + 0.5, w - 1, h - 1, h / 2 - 0.5); c.strokeStyle = edge; c.lineWidth = 1; c.stroke();
  c.restore();
}
const edgeOf = (f: Face) => (f.disabled ? 'rgba(118,118,118,0.3)' : 'rgba(118,118,118,0.5)');
const backOf = (f: Face) => (f.dark ? '#3b3b3b' : f.disabled ? '#fafafa' : '#efefef');
export const THUMB = 16;
export function slider(c: Ctx, x: number, y: number, w: number, h: number, k: number, f: Face) {
  const at = THUMB / 2 + (w - THUMB) * k;
  bar(c, x + 1, y + h / 2 - 4, w - 2, 8, at - 1, on(f), edgeOf(f), backOf(f));
  c.beginPath(); c.arc(x + at, y + h / 2, THUMB / 2 - 0.5, 0, 7); c.fillStyle = on(f); c.fill();
}
/** A progress bar (`k` null: how far is not known) or a meter. */
export function progress(c: Ctx, x: number, y: number, w: number, h: number, k: number | null, f: Face, fill?: string) {
  const t = h * 0.4;
  bar(c, x, y + (h - t) / 2, w, t, w * (k ?? 0.2), fill ?? f.accent, edgeOf(f), backOf(f));
}
export function chevron(c: Ctx, right: number, mid: number, color: string) {
  c.strokeStyle = color; c.lineWidth = 2; c.beginPath(); c.moveTo(right - 8, mid - 2); c.lineTo(right - 4, mid + 2); c.lineTo(right, mid - 2); c.stroke();
}
