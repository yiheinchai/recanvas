// The sizes the browser gives its viewport, measured on hidden real elements: what `position: fixed` fills, what `100vh`,
// `100svh`, `100lvh` and `100dvh` are, and `env(safe-area-inset-*)`. None of them follows from innerHeight. On phones and
// tablets they differ from each other, by the browser's toolbars or by the status bar over an app added to the home
// screen, and they change without a `resize` event.

import { viewport } from './css/values';
import { viewRoot } from './host';

/** The browser's own answer: the real root element is made to give the drawn page's sizes (see twins.ts). */
const own = (k: 'clientWidth' | 'clientHeight') => Object.getOwnPropertyDescriptor(Element.prototype, k)!.get!;
const widthOf = own('clientWidth'), heightOf = own('clientHeight');

const UNITS = ['vw', 'svw', 'lvw', 'dvw', 'vh', 'svh', 'lvh', 'dvh'] as const;
/** What an env() that the browser does not know comes out as. */
const UNKNOWN = -99999;

let box: HTMLElement | null = null;
const units = new Map<string, HTMLElement>();
const envs = new Map<string, HTMLElement>();
let watch: ResizeObserver | null = null;

function add(css: string): HTMLElement {
  const e = document.createElement('div');
  e.style.cssText = `position:absolute;left:0;top:0;width:0;height:0;${css}`;
  box!.append(e);
  watch?.observe(e);
  return e;
}

/** Measure all of it. `changed` is called when the browser changes any of it afterwards. */
export function measureViewport(changed: () => void) {
  if (!box) {
    box = document.createElement('div');
    box.setAttribute('aria-hidden', 'true');
    // (`strict` containment: nothing in it can make the page scroll)
    box.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;visibility:hidden;pointer-events:none;contain:strict;z-index:-1';
    viewRoot().append(box);
    if (typeof ResizeObserver !== 'undefined') {
      let key = '';
      watch = new ResizeObserver(() => { const was = key; key = read(); if (was && was !== key) changed(); });
      watch.observe(box);
    }
    for (const u of UNITS) units.set(u, add(u.endsWith('w') ? `width:100${u}` : `height:100${u}`));
    viewport.env = envOf;
  }
  read();
}

function read(): string {
  const r = box!.getBoundingClientRect(), de = document.documentElement, v = viewport;
  v.w = widthOf.call(de) || innerWidth; v.h = heightOf.call(de) || innerHeight;
  v.fixedW = r.width || v.w; v.fixedH = r.height || v.h;
  for (const [u, e] of units) {
    const q = e.getBoundingClientRect(), wide = u.endsWith('w');
    v.units[u] = (wide ? q.width : q.height) || (wide ? innerWidth : innerHeight);
  }
  let key = `${v.w} ${v.h} ${v.fixedW} ${v.fixedH} ${Object.values(v.units).join(' ')}`;
  for (const [n, e] of envs) key += ` ${n}${valueOf(e)}`;
  return (v.key = key);
}

const valueOf = (e: HTMLElement) => parseFloat(getComputedStyle(e).marginLeft);
/** An environment variable's length in px, or null when the browser has none of that name. */
function envOf(name: string): number | null {
  let e = envs.get(name);
  // (its width is there to be observed)
  if (!e) { envs.set(name, e = add(`margin-left:env(${name},${UNKNOWN}px);width:env(${name},0px)`)); viewport.key += ` ${name}${valueOf(e)}`; }
  const v = valueOf(e);
  return v === UNKNOWN || !Number.isFinite(v) ? null : v;
}

let unitAt = 0, unit = 1;
/** The browser places boxes and baselines on whole device pixels: the size of one in CSS px. (Not so in Chromium while a
 * device's scale is emulated: there it is a CSS px. A border tells, as its width is a whole number of the same unit.) */
export function pixel(): number {
  const d = window.devicePixelRatio || 1;
  if (d !== unitAt) {
    unitAt = d; unit = 1;
    if (d > 1) {
      const e = document.createElement('div');
      e.style.cssText = `position:absolute;visibility:hidden;border-top:${1 + 1 / d + 0.001}px solid`;
      viewRoot().append(e);
      if (parseFloat(getComputedStyle(e).borderTopWidth) > 1) unit = 1 / d;
      e.remove();
    }
  }
  return unit;
}
/** `v` on the nearest whole pixel. */
export function snap(v: number): number { const u = pixel(); return u === 1 ? Math.round(v) : Math.round(v / u) * u; }
