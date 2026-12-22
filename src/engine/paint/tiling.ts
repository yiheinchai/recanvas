// Where the tiles of a background layer go (CSS Backgrounds 3: size, position, repeat).

import { type Len, resolveLen, splitWS, parseLen } from '../css/values';

export interface Tiling { w: number; h: number; x: number; y: number; stepX: number; stepY: number; repX: boolean; repY: boolean }
interface LenEnv { fontSize: number; rootFontSize: number; vw: number; vh: number }

/** Offset of a tile in the free space: `<position>` along one axis, including `right 10px`. */
export function offsetIn(v: string, free: number, lc: LenEnv): number {
  const p = splitWS(v);
  const one = (t: string): number => {
    if (t === 'left' || t === 'top') return 0;
    if (t === 'right' || t === 'bottom') return free;
    if (t === 'center') return free / 2;
    const l = parseLen(t, lc);
    return l == null ? 0 : resolveLen(l, free);
  };
  if (p.length < 2) return one(p[0] ?? '0');
  const from = p[0] === 'right' || p[0] === 'bottom';
  const l = parseLen(p[1], lc), d = l == null ? 0 : resolveLen(l, free);
  return from ? free - d : one(p[0]) + d;
}

/** `natural` is the image's own size, null for a gradient. */
export function tiling(size: string, posX: string, posY: string, repeat: string, ow: number, oh: number, natural: [number, number] | null, lc: LenEnv): Tiling {
  let w = natural ? natural[0] : ow, h = natural ? natural[1] : oh;
  const sz = splitWS(size);
  const autoW = !sz[0] || sz[0] === 'auto', autoH = !sz[1] || sz[1] === 'auto';
  if (sz[0] === 'cover' || sz[0] === 'contain') {
    if (natural) {
      const k = sz[0] === 'cover' ? Math.max(ow / w, oh / h) : Math.min(ow / w, oh / h);
      w *= k; h *= k;
    }
  } else if (!autoW || !autoH) {
    const len = (t: string, of: number) => { const l: Len | null = parseLen(t, lc); return l == null ? of : Math.max(0, resolveLen(l, of)); };
    const nw = autoW ? null : len(sz[0], ow), nh = autoH ? null : len(sz[1], oh);
    const ratio = natural && natural[1] ? natural[0] / natural[1] : null;
    w = nw ?? (ratio ? nh! * ratio : ow);
    h = nh ?? (ratio ? nw! / ratio : oh);
  }
  const r = splitWS(repeat);
  let rx = r[0] ?? 'repeat', ry = r[1] ?? rx;
  if (rx === 'repeat-x') { rx = 'repeat'; ry = 'no-repeat'; } else if (rx === 'repeat-y') { rx = 'no-repeat'; ry = 'repeat'; }
  if (rx === 'round' && w > 0) { const n = Math.max(1, Math.round(ow / w)), nw = ow / n; if (autoH && natural && ry !== 'round') h *= nw / w; w = nw; }
  if (ry === 'round' && h > 0) { const n = Math.max(1, Math.round(oh / h)), nh = oh / n; if (autoW && natural && rx !== 'round') w *= nh / h; h = nh; }
  let x = offsetIn(posX, ow - w, lc), y = offsetIn(posY, oh - h, lc), stepX = w, stepY = h;
  if (rx === 'space' && w > 0) { const n = Math.floor(ow / w); if (n > 1) { stepX = w + (ow - n * w) / (n - 1); x = 0; } else rx = 'no-repeat'; }
  if (ry === 'space' && h > 0) { const n = Math.floor(oh / h); if (n > 1) { stepY = h + (oh - n * h) / (n - 1); y = 0; } else ry = 'no-repeat'; }
  return { w, h, x, y, stepX, stepY, repX: rx !== 'no-repeat', repY: ry !== 'no-repeat' };
}
