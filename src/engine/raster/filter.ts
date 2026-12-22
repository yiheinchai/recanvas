// `ctx.filter` for browsers without it (Safari): the filter functions of CSS worked out in script, for `drawImage`.
// Whoever draws sets the filter, draws one image and restores the context, so one filter at a time is kept.

type C2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
let active: { ctx: C2D; filter: string } | null = null;
/** Take the filter off its context while other things are drawn (a layer it is for), and put it back. */
export const suspendFilter = () => { const a = active; active = null; return () => { active = a; }; };

/** Give contexts of this kind a `filter`, if the browser does not. */
export function installFilter(proto: C2D | undefined) {
  if (!proto || Reflect.has(proto, 'filter')) return;
  const draw = proto.drawImage as (...a: unknown[]) => void, restore = proto.restore;
  Object.defineProperty(proto, 'filter', {
    configurable: true,
    get(this: C2D) { return active?.ctx === this ? active.filter : 'none'; },
    set(this: C2D, v: string) { if (v !== 'none' && v) active = { ctx: this, filter: v }; else if (active?.ctx === this) active = null; },
  });
  proto.restore = function (this: C2D) { if (active?.ctx === this) active = null; restore.call(this); };
  (proto as { drawImage: unknown }).drawImage = function (this: C2D, ...a: unknown[]) {
    if (active?.ctx !== this) { draw.apply(this, a); return; }
    const f = active.filter, img = a[0] as OffscreenCanvas, n = a.slice(1) as number[];
    active = null;
    const [sx, sy, sw, sh, x, y, w, h] = n.length === 8 ? n : [0, 0, img.width, img.height, n[0], n[1], n[2] ?? img.width, n[3] ?? img.height];
    if (w > 0 && h > 0) {
      const r = filtered(img, [sx, sy, sw, sh], w, h, f, draw);
      draw.call(this, r.c, 0, 0, r.c.width, r.c.height, x - r.pad, y - r.pad, r.c.width, r.c.height);
    }
    active = { ctx: this, filter: f };
  };
}

export type Step = { kind: 'blur'; r: number } | { kind: 'shadow'; args: string } | { kind: 'matrix'; m: number[] };
const amount = (v: string, or: number) => { const t = v.trim(); return !t ? or : t.endsWith('%') ? parseFloat(t) / 100 : parseFloat(t); };
/** The functions of a filter, as blurs, shadows and colour matrices (rows of r, g, b, a and a constant in 0..255). */
export function filterSteps(f: string): Step[] {
  const out: Step[] = [];
  for (const [, name, arg] of f.matchAll(/([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)/gi)) {
    const d = (k: number, c = 0) => [k, 0, 0, 0, c, 0, k, 0, 0, c, 0, 0, k, 0, c, 0, 0, 0, 1, 0];
    const mix = (r: number[][]) => [...r[0], 0, 0, ...r[1], 0, 0, ...r[2], 0, 0, 0, 0, 0, 1, 0];
    switch (name.toLowerCase()) {
      case 'blur': { const r = parseFloat(arg) || 0; if (r > 0) out.push({ kind: 'blur', r }); break; }
      case 'drop-shadow': out.push({ kind: 'shadow', args: arg }); break;
      case 'brightness': out.push({ kind: 'matrix', m: d(amount(arg, 1)) }); break;
      case 'contrast': { const k = amount(arg, 1); out.push({ kind: 'matrix', m: d(k, 127.5 * (1 - k)) }); break; }
      case 'invert': { const k = Math.min(1, amount(arg, 1)); out.push({ kind: 'matrix', m: d(1 - 2 * k, 255 * k) }); break; }
      case 'opacity': out.push({ kind: 'matrix', m: [1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, Math.min(1, amount(arg, 1)), 0] }); break;
      case 'grayscale': case 'saturate': {
        const s = name.toLowerCase() === 'saturate' ? amount(arg, 1) : 1 - Math.min(1, amount(arg, 1));
        out.push({ kind: 'matrix', m: mix([[0.2126 + 0.7874 * s, 0.7152 - 0.7152 * s, 0.0722 - 0.0722 * s], [0.2126 - 0.2126 * s, 0.7152 + 0.2848 * s, 0.0722 - 0.0722 * s], [0.2126 - 0.2126 * s, 0.7152 - 0.7152 * s, 0.0722 + 0.9278 * s]]) });
        break;
      }
      case 'sepia': {
        const s = 1 - Math.min(1, amount(arg, 1));
        out.push({ kind: 'matrix', m: mix([[0.393 + 0.607 * s, 0.769 - 0.769 * s, 0.189 - 0.189 * s], [0.349 - 0.349 * s, 0.686 + 0.314 * s, 0.168 - 0.168 * s], [0.272 - 0.272 * s, 0.534 - 0.534 * s, 0.131 + 0.869 * s]]) });
        break;
      }
      case 'hue-rotate': {
        const a = arg.includes('rad') && !arg.includes('grad') ? parseFloat(arg) : (parseFloat(arg) || 0) * (arg.includes('turn') ? 2 * Math.PI : Math.PI / 180), c = Math.cos(a), s = Math.sin(a);
        out.push({ kind: 'matrix', m: mix([
          [0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928],
          [0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283],
          [0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]]) });
        break;
      }
    }
  }
  return out;
}

function shadowOf(args: string) {
  const lens: number[] = [];
  const colour = args.replace(/(^|\s)(-?[\d.]+)(px)?(?=\s|$)/g, (_, a: string, n: string) => { lens.push(Number(n)); return a; }).trim();
  return { x: lens[0] ?? 0, y: lens[1] ?? 0, r: lens[2] ?? 0, colour: colour || '#000' };
}

function filtered(img: OffscreenCanvas, from: number[], w: number, h: number, f: string, draw: (...a: unknown[]) => void): { c: OffscreenCanvas; pad: number } {
  const steps = filterSteps(f);
  let pad = 0;
  for (const s of steps) { if (s.kind === 'blur') pad += Math.ceil(s.r * 3); else if (s.kind === 'shadow') { const q = shadowOf(s.args); pad += Math.ceil(Math.max(Math.abs(q.x), Math.abs(q.y)) + q.r * 1.5); } }
  const W = Math.ceil(w) + 2 * pad, H = Math.ceil(h) + 2 * pad;
  let c = new OffscreenCanvas(W, H), x = c.getContext('2d', { willReadFrequently: true })!;
  draw.call(x, img, ...from, pad, pad, w, h);
  for (const s of steps) {
    if (s.kind === 'shadow') {
      const q = shadowOf(s.args), n = new OffscreenCanvas(W, H), nx = n.getContext('2d', { willReadFrequently: true })!;
      nx.shadowColor = q.colour; nx.shadowOffsetX = q.x; nx.shadowOffsetY = q.y; nx.shadowBlur = q.r;
      draw.call(nx, c, 0, 0);
      c = n; x = nx;
    } else if (s.kind === 'matrix') {
      const d = x.getImageData(0, 0, W, H);
      applyMatrix(d.data, s.m);
      x.putImageData(d, 0, 0);
    } else {
      // (a wide blur is worked out on a smaller picture)
      const k = Math.min(1, 3 / s.r), sw = Math.max(1, Math.round(W * k)), sh = Math.max(1, Math.round(H * k));
      const t = new OffscreenCanvas(sw, sh), tx = t.getContext('2d', { willReadFrequently: true })!;
      tx.imageSmoothingQuality = 'high';
      draw.call(tx, c, 0, 0, W, H, 0, 0, sw, sh);
      const d = tx.getImageData(0, 0, sw, sh);
      blur(d.data, sw, sh, s.r * k);
      tx.putImageData(d, 0, 0);
      x.clearRect(0, 0, W, H);
      x.imageSmoothingQuality = 'high';
      draw.call(x, t, 0, 0, sw, sh, 0, 0, W, H);
    }
  }
  return { c, pad };
}

export function applyMatrix(d: Uint8ClampedArray, m: number[]) {
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (!a) continue;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    d[i] = m[0] * r + m[1] * g + m[2] * b + m[3] * a + m[4];
    d[i + 1] = m[5] * r + m[6] * g + m[7] * b + m[8] * a + m[9];
    d[i + 2] = m[10] * r + m[11] * g + m[12] * b + m[13] * a + m[14];
    d[i + 3] = m[15] * r + m[16] * g + m[17] * b + m[18] * a + m[19];
  }
}

/** A Gaussian blur, as three box blurs each way (on premultiplied colours). */
export function blur(d: Uint8ClampedArray, w: number, h: number, sigma: number) {
  const n = 3, ideal = Math.sqrt((12 * sigma * sigma) / n + 1);
  let lo = Math.floor(ideal); if (lo % 2 === 0) lo--;
  const m = Math.round((12 * sigma * sigma - n * lo * lo - 4 * n * lo - 3 * n) / (-4 * lo - 4));
  let a = new Float32Array(d.length), b = new Float32Array(d.length);
  for (let i = 0; i < d.length; i += 4) { const k = d[i + 3] / 255; a[i] = d[i] * k; a[i + 1] = d[i + 1] * k; a[i + 2] = d[i + 2] * k; a[i + 3] = d[i + 3]; }
  const pass = (src: Float32Array, out: Float32Array, lines: number, len: number, line: number, step: number, r: number) => {
    const inv = 1 / (2 * r + 1);
    for (let l = 0; l < lines; l++) for (let ch = 0; ch < 4; ch++) {
      const at = l * line + ch;
      let sum = 0;
      for (let i = 0; i <= r && i < len; i++) sum += src[at + i * step];
      for (let i = 0; i < len; i++) {
        out[at + i * step] = sum * inv;
        if (i + r + 1 < len) sum += src[at + (i + r + 1) * step];
        if (i - r >= 0) sum -= src[at + (i - r) * step];
      }
    }
  };
  for (let i = 0; i < n; i++) {
    const r = ((i < m ? lo : lo + 2) - 1) / 2;
    if (r <= 0) continue;
    pass(a, b, h, w, w * 4, 4, r); pass(b, a, w, h, 4, w * 4, r);
  }
  for (let i = 0; i < d.length; i += 4) { const al = a[i + 3], k = al > 0 ? 255 / al : 0; d[i] = a[i] * k; d[i + 1] = a[i + 1] * k; d[i + 2] = a[i + 2] * k; d[i + 3] = al; }
}
