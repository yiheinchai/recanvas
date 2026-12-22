// clip-path's basic shapes.

import { resolveLen, parseLen, splitComma, splitWS, type LenCtx } from '../css/values';
import { offsetIn } from './tiling';

type P2D = Path2D | CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export interface ShapeBox { x: number; y: number; w: number; h: number }

/** Add the shape to the current path, or return its own path (null if the shape is not known: nothing is clipped). */
export function shapePath(p: P2D, v: string, b: ShapeBox, lc: LenCtx, newPath: (d: string) => Path2D): { rule: CanvasFillRule; path?: Path2D } | null {
  const m = /^\s*([a-z-]+)\((.*)\)\s*([a-z-]+)?\s*$/is.exec(v);
  if (!m) return null;
  const len = (t: string, of: number) => { const l = parseLen(t, lc); return l == null ? 0 : resolveLen(l, of); };
  const at = (t: string): [number, number] => {
    const q = splitWS(t || '50% 50%');
    let x = q[0], y = q[1] ?? 'center';
    if (/^(top|bottom)$/.test(x) || /^(left|right)$/.test(y)) [x, y] = [y, x];
    return [b.x + offsetIn(x, b.w, lc), b.y + offsetIn(y, b.h, lc)];
  };
  const args = m[2].trim();
  switch (m[1].toLowerCase()) {
    case 'inset': case 'xywh': case 'rect': {
      const [box, round] = args.split(/\bround\b/);
      const q = splitWS(box.trim()).map(x => (x === 'auto' ? '0px' : x));
      let x: number, y: number, w: number, h: number;
      if (m[1] === 'xywh') { x = len(q[0], b.w); y = len(q[1], b.h); w = len(q[2], b.w); h = len(q[3], b.h); }
      else {
        const [t, r = t, bt = t, l = r] = q;
        x = len(l, b.w); y = len(t, b.h); w = b.w - x - len(r, b.w); h = b.h - y - len(bt, b.h);
        if (m[1] === 'rect') { w = len(r, b.w) - x; h = len(bt, b.h) - y; }
      }
      w = Math.max(0, w); h = Math.max(0, h);
      if (!round) { p.rect(b.x + x, b.y + y, w, h); return { rule: 'nonzero' }; }
      const [rh, rv] = round.split('/').map(s => splitWS(s.trim()));
      const four = (l: string[]) => { const [A, B = A, C = A, D = B] = l; return [A, B, C, D]; };
      const H = four(rh), V = four(rv ?? rh);
      p.roundRect(b.x + x, b.y + y, w, h, H.map((r, i) => ({ x: len(r, b.w), y: len(V[i], b.h) })));
      return { rule: 'nonzero' };
    }
    case 'circle': case 'ellipse': {
      const [size, pos = ''] = args.split(/\bat\b/);
      const [cx, cy] = at(pos.trim());
      const s = splitWS(size.trim());
      const dx = [cx - b.x, b.x + b.w - cx].map(Math.abs), dy = [cy - b.y, b.y + b.h - cy].map(Math.abs);
      const side = (t: string | undefined, d: number[], of: number) => (t === 'farthest-side' ? Math.max(...d) : !t || t === 'closest-side' ? Math.min(...d) : len(t, of));
      let rx: number, ry: number;
      if (m[1] === 'circle') rx = ry = side(s[0], [...dx, ...dy], Math.hypot(b.w, b.h) / Math.SQRT2); else { rx = side(s[0], dx, b.w); ry = side(s[1], dy, b.h); }
      p.moveTo(cx + rx, cy); p.ellipse(cx, cy, Math.max(0, rx), Math.max(0, ry), 0, 0, Math.PI * 2);
      return { rule: 'nonzero' };
    }
    case 'polygon': {
      let rule: CanvasFillRule = 'nonzero';
      let first = true;
      for (const part of splitComma(args)) {
        const q = splitWS(part);
        if (q.length === 1) { if (q[0] === 'evenodd') rule = 'evenodd'; continue; }
        const x = b.x + len(q[0], b.w), y = b.y + len(q[1], b.h);
        if (first) p.moveTo(x, y); else p.lineTo(x, y);
        first = false;
      }
      p.closePath();
      return { rule };
    }
    case 'path': {
      const d = /["']([^"']*)["']/.exec(args)?.[1];
      return d ? { rule: /^\s*evenodd/.test(args) ? 'evenodd' : 'nonzero', path: newPath(d) } : null;
    }
  }
  return null;
}
