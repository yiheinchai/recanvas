// Floats: where the ones of a block formatting context are, for what is laid out beside them.

import type { Box } from './box';

interface Item { left: boolean; x0: number; x1: number; y0: number; y1: number }
/** The floats of one formatting context, and where the content box being laid out starts in it. */
export interface FloatContext { items: Item[]; x: number; y: number; last: number }

export let floats: FloatContext | null = null;
export function setFloats(f: FloatContext | null) { floats = f; }
/** Has the page any floats? (Nothing here costs anything until it has.) */
export let anyFloats = false;
export function noteFloat() { anyFloats = true; }

const known = new WeakMap<Box, boolean>();
/** Does `b` have floats that reach out of it? */
export function leaksFloats(b: Box, isRoot: (b: Box) => boolean): boolean {
  let k = known.get(b);
  if (k === undefined) {
    k = b.children.some(c => c.inner !== 'text' && !c.isPositioned && (c.style.float !== 'none' || (!isRoot(c) && leaksFloats(c, isRoot))));
    known.set(b, k);
  }
  return k;
}

/** How far floats come into a content box of width `w` from its left and right, between `y` and `y + h` in it. */
export function edgesAt(y: number, h: number, w: number): [number, number] {
  let l = 0, r = 0;
  const f = floats;
  if (!f) return [0, 0];
  const a = f.y + y, b = a + Math.max(h, 0.01);
  for (const i of f.items) {
    if (i.y1 <= a + 0.001 || i.y0 >= b || i.y1 <= i.y0) continue;
    if (i.left) l = Math.max(l, i.x1 - f.x); else r = Math.max(r, f.x + w - i.x0);
  }
  return [l, r];
}

/** The first place below `y` where a float ends (`null`: there is none). */
export function nextBottom(y: number): number | null {
  const f = floats!;
  let n = Infinity;
  for (const i of f.items) if (i.y1 - f.y > y + 0.001) n = Math.min(n, i.y1 - f.y);
  return n === Infinity ? null : n;
}

/** Where what clears `side` can start, in the content box. */
export function clearTo(side: string): number {
  const f = floats;
  let y = -Infinity;
  if (f) for (const i of f.items) if (side === 'both' || side === (i.left ? 'left' : 'right') || side === (i.left ? 'inline-start' : 'inline-end')) y = Math.max(y, i.y1 - f.y);
  return y;
}

/** Put a float that has been laid out in the content box (of `box`, `w` wide), at `y` or below. */
export function placeFloat(b: Box, box: Box, w: number, y: number) {
  const f = floats!, left = b.style.float === 'left' || b.style.float === 'inline-start';
  const bw = b.ml + b.w + b.mr, bh = b.mt + b.h + b.mb;
  y = Math.max(y, f.last - f.y, clearTo(b.style.clear));
  let l = 0, r = 0;
  for (;;) {
    [l, r] = edgesAt(y, bh, w);
    if (l + r + bw <= w + 0.01 || (!l && !r)) break;
    const n = nextBottom(y);
    if (n == null) break;
    y = n;
  }
  const x = left ? l : w - r - bw;
  b.x = box.bl + box.pl + x + b.ml; b.y = box.bt + box.pt + y + b.mt;
  f.last = f.y + y;
  f.items.push({ left, x0: f.x + x, x1: f.x + x + bw, y0: f.y + y, y1: f.y + y + bh });
}

export function floatsBottom(): number {
  let y = 0;
  for (const i of floats!.items) y = Math.max(y, i.y1);
  return y;
}
