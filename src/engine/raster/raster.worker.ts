/// <reference lib="webworker" />
// The raster worker: replays the drawing operations recorded on the main thread into its own canvases and sends the
// pictures back for the page's canvases to show, so turning paint into pixels never blocks the main thread — as a
// browser rasterises the DOM's display lists on its raster threads.

import { METHODS, OP, PROPS, ROWS, SET, SurfKind, sameWidth, unq, type AckMsg, type DiffersMsg, type FaceMsg, type FrameMsg, type TextCheck, type GradArg, type LayerArg, type RefArg, type Job } from './ops';

import { installFilter, suspendFilter } from './filter';

type Ctx = OffscreenCanvasRenderingContext2D;
installFilter(OffscreenCanvasRenderingContext2D.prototype);
const scope = self as unknown as DedicatedWorkerGlobalScope & { fonts?: FontFaceSet };

interface Surf { c: OffscreenCanvas; x: Ctx; k: SurfKind;
  /** The operations that drew all of it, when they can be replayed on their own; and whether its picture was sent
   * without keeping a copy (they are replayed when idle, or before the next partial repaint). */
  redo: { ops: unknown[]; part?: [number, number, number] } | null; blank: boolean;
  /** How often it was drawn into (see warm). */
  n: number; live: boolean }
const surfaces = new Map<number, Surf>();
/** Shown surfaces drawn since the last picture was sent. */
const drawn = new Set<number>();
const images = new Map<number, ImageBitmap>();
/** Web font faces by key: resolved when the page sent them and they are ready to draw with. */
const faces = new Map<string, { done: Promise<void>; got: () => void }>();
/** Canvases are drawn in ordinary memory: exact, and the same everywhere. */
const CPU = true;


function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return Promise.race([p, new Promise<null>(r => setTimeout(() => r(null), ms))]);
}

const faceOf = (key: string) => {
  let f = faces.get(key);
  if (!f) { let got!: () => void; const done = new Promise<void>(r => { got = r; }); faces.set(key, f = { done, got }); }
  return f;
};
async function addFace(m: FaceMsg) {
  const { got } = faceOf(m.key);
  if (m.src != null && scope.fonts) {
    try {
      const d = m.desc, f = new FontFace(unq(d.family), m.src, { style: d.style, weight: d.weight, stretch: d.stretch, unicodeRange: d.range, display: 'block' });
      scope.fonts.add(f);
      await f.load();
      faceGen++; named.clear();
    } catch { /* text in it will not be as wide as the page measured: see verify */ }
  }
  got();
}

/** Browsers keep what a font string stood for when a worker first used it (Chromium for good, in every context), also
 * when a face for it is added later: the string gets a family nobody has at its end, another one after each face. */
let faceGen = 0;
const named = new Map<string, string>();
function fontNow(font: string): string {
  if (!faceGen) return font;
  let n = named.get(font);
  if (n === undefined) { if (named.size > 2000) named.clear(); named.set(font, n = `${font}, "-faces-${faceGen}"`); }
  return n;
}
let measuring: Ctx | null = null;
let goOn: ((again: boolean) => void) | null = null;
/** Draw text only in the fonts the page measured it in: whatever makes them differ (a font this worker could not get, a
 * system font that workers do not have), the page is told, and either goes on or takes over the drawing. */
async function verify(checks: TextCheck[]) {
  const x = (measuring ??= new OffscreenCanvas(1, 1).getContext('2d')!);
  for (let i = 0; i < checks.length; i++) {
    const c = checks[i];
    x.font = fontNow(c[0]); x.fontKerning = 'normal'; x.letterSpacing = `${c[2]}px`;
    const width = x.measureText(c[1]).width;
    if (sameWidth(width, c[3])) continue;
    scope.postMessage({ t: 'differs', check: c, width } satisfies DiffersMsg);
    // (`again`: a font was not ready on one of the sides)
    if (await new Promise<boolean>(r => { goOn = r; })) i--;
  }
}

// ---------------- replay ----------------
const dPaths = new Map<string, Path2D>();
function buildPath(ops: unknown[][]): Path2D {
  if (ops.length === 1 && ops[0][0] === 'd') {
    const d = ops[0][1] as string;
    let p = dPaths.get(d);
    if (!p) { p = new Path2D(d); if (dPaths.size > 5000) dPaths.clear(); dPaths.set(d, p); }
    return p;
  }
  const p = ops.length && ops[0][0] === 'd' ? new Path2D(ops[0][1] as string) : new Path2D();
  for (let i = ops.length && ops[0][0] === 'd' ? 1 : 0; i < ops.length; i++) {
    const o = ops[i], k = o[0] as string;
    if (k === 'd') p.addPath(new Path2D(o[1] as string));
    else if (k === 'add') { const q = buildPath(o[1] as unknown[][]); const m = o[2] as number[] | null; if (m) p.addPath(q, new DOMMatrix(m)); else p.addPath(q); }
    else (p as unknown as Record<string, (...a: unknown[]) => void>)[k](...o.slice(1));
  }
  return p;
}

function gradient(x: Ctx, g: GradArg): CanvasGradient {
  const a = g.a;
  const gr = g.g === 'linear' ? x.createLinearGradient(a[0], a[1], a[2], a[3])
    : g.g === 'radial' ? x.createRadialGradient(a[0], a[1], a[2], a[3], a[4], a[5])
      : x.createConicGradient(a[0], a[1], a[2]);
  for (const [o, c] of g.s) { try { gr.addColorStop(o, c); } catch { /* invalid stop: ignored, as on the main thread */ } }
  return gr;
}

type Layers = Map<number, OffscreenCanvas>;
const FONT = PROPS.indexOf('font');
/** Layers not drawn yet because the part being replayed does not show them. */
const later = new Map<number, LayerArg>();
const drawnLayers = new WeakMap<object, OffscreenCanvas>();
/** Set while replaying when something drawn exists in this frame only (a layer or a live canvas's picture). */
let shared = false;
const once = new Set<number>();
function source(s: unknown, layers: Layers): CanvasImageSource | null {
  if (typeof s === 'number') { if (once.has(s)) shared = true; return images.get(s) ?? null; }
  const o = s as LayerArg & RefArg;
  if (o.R !== undefined) {
    shared = true;
    const skipped = later.get(o.R);
    return layers.get(o.R) ?? (skipped ? source(skipped, layers) : null);
  }
  // (drawn for another tile of the same frame)
  const had = drawnLayers.get(o);
  if (had) { layers.set(o.L, had); return had; }
  const c = new OffscreenCanvas(Math.max(1, o.w), Math.max(1, o.h));
  layers.set(o.L, c);
  drawnLayers.set(o, c);
  // (canvases drawn into for the first time come in a second go, and may use it)
  later.set(o.L, o);
  const x = c.getContext('2d', { ...o.o, willReadFrequently: CPU }) as Ctx | null;
  if (x) replay(o.ops, x, layers);
  return c;
}

/** Canvases that layers are drawn in and used from again: a new canvas costs its first drawing a wait for the page's
 * thread in some browsers. Each is in its first saved state while free. */
const pool: { c: OffscreenCanvas; x: Ctx }[] = [];
function takeLayer(w: number, h: number): { c: OffscreenCanvas; x: Ctx } {
  let at = -1;
  for (let i = 0; i < pool.length; i++) { const c = pool[i].c; if (c.width >= w && c.height >= h && (at < 0 || c.width * c.height < pool[at].c.width * pool[at].c.height)) at = i; }
  let l: { c: OffscreenCanvas; x: Ctx };
  if (at >= 0) l = pool.splice(at, 1)[0];
  else {
    const c = new OffscreenCanvas(Math.ceil(w / 256) * 256, Math.ceil(h / 128) * 128);
    l = { c, x: c.getContext('2d', { willReadFrequently: CPU }) as Ctx };
    l.x.save();
  }
  l.x.restore(); l.x.save();
  l.x.clearRect(0, 0, w, h);
  l.x.beginPath(); l.x.rect(0, 0, w, h); l.x.clip();
  return l;
}
function freeLayer(l: { c: OffscreenCanvas; x: Ctx }) { pool.push(l); if (pool.length > 6) { const o = pool.shift()!; o.c.width = 0; o.c.height = 0; } }

/** Replay a part of a shared recording (see Job.part). */
function replayPart(ops: unknown[], x: Ctx, layers: Layers, part: [number, number, number] | undefined) {
  if (!part) { replay(ops, x, layers); return; }
  x.setTransform(1, 0, 0, 1, 0, 0);
  x.save();
  x.beginPath(); x.rect(0, part[1], x.canvas.width, part[2] - part[1]); x.clip();
  replay(ops, x, layers, part[0], part);
  x.restore();
}
/** Returns how many saved states are left open (a group read while it is still being painted: a backdrop inside it). */
function replay(ops: unknown[], x: Ctx, layers: Layers, dy = 0, part?: [number, number, number]): number {
  let open = 0;
  // (device coordinates: whether the transform is the identity, for skipping layers outside the part)
  let ident = false;
  const stack: boolean[] = [];
  const X = x as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (let i = 0; i < ops.length;) {
    const code = ops[i] as number, n = ops[i + 1] as number, a0 = i + 2;
    i = a0 + n;
    if (code === ROWS) {
      if (part && ((ops[a0] as number) - dy >= part[2] || (ops[a0 + 1] as number) - dy <= part[1])) i += ops[a0 + 2] as number;
      continue;
    }
    if (code === SET) {
      let v = ops[a0 + 1];
      if (ops[a0] === FONT) v = fontNow(v as string);
      else if (v && typeof v === 'object' && 'g' in (v as object)) v = gradient(x, v as GradArg);
      (x as unknown as Record<string, unknown>)[PROPS[ops[a0] as number]] = v;
      continue;
    }
    const m = METHODS[code];
    if (part) {
      if (m === 'setTransform') ident = ops[a0] === 1 && ops[a0 + 1] === 0 && ops[a0 + 2] === 0 && ops[a0 + 3] === 1 && ops[a0 + 4] === 0 && ops[a0 + 5] === 0;
      else if (m === 'save') stack.push(ident);
      else if (m === 'restore') ident = stack.pop() ?? false;
      else if (m === 'transform' || m === 'translate' || m === 'scale' || m === 'rotate') ident = false;
      else if (m === 'drawImage' && ident && n === 3) {
        const o = ops[a0] as LayerArg, y = ops[a0 + 2] as number;
        if (typeof o === 'object' && o.L !== undefined && (y - dy >= part[2] || y + o.h - dy <= part[1])) { later.set(o.L, o); continue; }
      }
    }
    // (the common ones called as they are: collecting their arguments took longer than drawing)
    const N = ops as number[];
    switch (code) {
      case OP.save: x.save(); open++; continue;
      case OP.restore: if (open) { x.restore(); open--; } continue;
      case OP.translate: x.translate(N[a0], N[a0 + 1]); continue;
      case OP.beginPath: x.beginPath(); continue;
      case OP.closePath: x.closePath(); continue;
      case OP.moveTo: x.moveTo(N[a0], N[a0 + 1]); continue;
      case OP.lineTo: x.lineTo(N[a0], N[a0 + 1]); continue;
      case OP.rect: x.rect(N[a0], N[a0 + 1], N[a0 + 2], N[a0 + 3]); continue;
      case OP.fillRect: x.fillRect(N[a0], N[a0 + 1], N[a0 + 2], N[a0 + 3]); continue;
      case OP.fillText: if (n === 3) { x.fillText(ops[a0] as string, N[a0 + 1], N[a0 + 2]); continue; } break;
      case OP.fill: if (!n) { x.fill(); continue; } break;
      case OP.stroke: if (!n) { x.stroke(); continue; } break;
      case OP.clip: if (!n) { x.clip(); continue; } break;
    }
    if (dy && m === 'setTransform') { x.setTransform(ops[a0] as number, ops[a0 + 1] as number, ops[a0 + 2] as number, ops[a0 + 3] as number, ops[a0 + 4] as number, (ops[a0 + 5] as number) - dy); continue; }
    const args = ops.slice(a0, a0 + n);
    if (m === 'fill' || m === 'stroke' || m === 'clip') {
      if (args.length && args[0] && typeof args[0] === 'object') args[0] = buildPath((args[0] as { p: unknown[][] }).p);
    } else if (m === 'drawImage') {
      const o = args[0] as LayerArg;
      if (typeof o === 'object' && o.L !== undefined && !o.keep) {
        const l = takeLayer(Math.max(1, o.w), Math.max(1, o.h));
        later.set(o.L, o);
        // (a canvas goes back to the pool in its first state: a clip left on it would show in the next layers)
        const resume = suspendFilter();
        for (let open = replay(o.ops, l.x, layers); open; open--) l.x.restore();
        resume();
        const r = (n === 9 ? args.slice(1) : n === 5 ? [0, 0, o.w, o.h, ...args.slice(1)] : [0, 0, o.w, o.h, args[1], args[2], o.w, o.h]) as [number, number, number, number, number, number, number, number];
        try {
          if (n === 3 && x.filter === 'none' && !x.shadowBlur && Number.isInteger(r[4]) && Number.isInteger(r[5])) {
            // (a part of a canvas is blended with other rounding than a whole one)
            x.save(); x.beginPath(); x.rect(r[4], r[5], o.w, o.h); x.clip();
            x.drawImage(l.c, r[4], r[5]);
            x.restore();
          } else x.drawImage(l.c, ...r);
        } catch { /* nothing to draw */ }
        freeLayer(l);
        continue;
      }
      const src = source(args[0], layers);
      if (!src) continue;
      args[0] = src;
    }
    try { X[m](...args); } catch { /* as on the main thread, a bad argument draws nothing */ }
  }
  return open;
}

function surface(id: number) { return surfaces.get(id); }

/** `skip`: surfaces redrawn whole by a later frame of the batch, whose drawing (and band copies) here is not done. */
function draw(m: FrameMsg, skip: Map<number, number> | null, at: number, more = false) {
  for (const [id, k, alpha, w, h, off] of m.surf ?? []) {
    // (a canvas of the page: what is drawn into it shows, and stays)
    const cv = off ?? new OffscreenCanvas(Math.max(1, w), Math.max(1, h));
    const x = cv.getContext('2d', { alpha, willReadFrequently: CPU }) as Ctx;
    surfaces.set(id, { c: cv, x, k, redo: null, blank: false, n: 0, live: !!off });
    if (off && CHROMIUM) queueWarm();
  }
  for (const [id, b] of m.imgs ?? []) images.set(id, b);
  for (const [id, , o] of m.imgs ?? []) if (o) once.add(id);
  const layers: Layers = new Map();
  for (const j of m.jobs) {
    // (what goes wrong with one surface must not keep the others from being drawn)
    try { drawJob(j, layers, skip, at); } catch (err) { if (!failed) console.error('raster worker', err); failed = true; }
  }
  if (more) return;
  for (const id of once) { images.get(id)?.close(); images.delete(id); }
  once.clear();
  later.clear();
  for (const l of wholes.values()) freeLayer(l);
  wholes.clear();
  if (m.free?.length) for (const s of surfaces.values()) refill(s);
  for (const id of m.free ?? []) { images.get(id)?.close(); images.delete(id); }
}
/** Something could not be drawn since the last answer. */
let failed = false;
function drawJob(j: Job, layers: Layers, skip: Map<number, number> | null, at: number) {
    const s = surface(j.id);
    if (!s) { if (!j.drop && j.ops?.length) failed = true; return; }
    if ((s.x as unknown as { isContextLost?(): boolean }).isContextLost?.()) failed = true;
    if (j.drop) { surfaces.delete(j.id); drawn.delete(j.id); s.c.width = 0; s.c.height = 0; return; }
    if (j.clear !== undefined && !(skip && (skip.get(j.id) ?? -1) > at)) {
      const x = s.x;
      x.save(); x.setTransform(1, 0, 0, 1, 0, 0);
      if (j.clear) { x.fillStyle = j.clear; x.fillRect(0, 0, s.c.width, s.c.height); } else x.clearRect(0, 0, s.c.width, s.c.height);
      x.restore();
      s.redo = null; s.blank = false;
      if (s.k !== SurfKind.Hidden) drawn.add(j.id);
    }
    if (j.size) { s.redo = null; s.blank = false; }
    if (j.size && (s.c.width !== j.size[0] || s.c.height !== j.size[1])) { s.c.width = j.size[0]; s.c.height = j.size[1]; }
    if (skip && (skip.get(j.id) ?? -1) > at) return;
    if (j.ops && j.ops.length) {
      s.n++;
      layers.set(j.id, s.c);
      if (!j.whole) refill(s);
      shared = false;
      if (j.self) copyPart(whole(j.ops, j.self, layers), s, j.part!);
      else replayPart(j.ops, s.x, layers, j.part);
      s.redo = j.whole && !shared && s.k === SurfKind.Kept ? { ops: j.ops, part: j.part } : null;
      s.blank = false;
    }
    if (s.k !== SurfKind.Hidden && (j.size || (j.ops && j.ops.length))) drawn.add(j.id);
    for (const [bid, y, h, w] of j.bands ?? []) {
      const b = surface(bid);
      if (!b) continue;
      if (w && (b.c.width !== w || b.c.height !== h)) { b.c.width = w; b.c.height = h; }
      const bx = b.x;
      bx.save(); bx.setTransform(1, 0, 0, 1, 0, 0); bx.globalAlpha = 1; bx.globalCompositeOperation = 'copy'; bx.filter = 'none';
      bx.drawImage(s.c, 0, y, s.c.width, h, 0, 0, b.c.width, h);
      bx.restore();
      if (b.k !== SurfKind.Hidden) drawn.add(bid);
    }
}

/** Operations that read what they painted, drawn whole for this frame (see Job.self). */
const wholes = new Map<unknown[], { c: OffscreenCanvas; x: Ctx }>();
function whole(ops: unknown[], self: NonNullable<Job['self']>, layers: Layers): OffscreenCanvas {
  let l = wholes.get(ops);
  if (!l) {
    wholes.set(ops, l = takeLayer(self.w, self.h));
    layers.set(self.id, l.c);
    for (let open = replay(ops, l.x, layers); open; open--) l.x.restore();
  }
  shared = true;
  return l.c;
}
function copyPart(c: OffscreenCanvas, s: Surf, [dy, from, to]: [number, number, number]) {
  const x = s.x;
  x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.beginPath(); x.rect(0, from, s.c.width, to - from); x.clip();
  x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.filter = 'none';
  x.clearRect(0, from, s.c.width, to - from); x.drawImage(c, 0, -dy);
  x.restore();
}

/** Draw a surface whose picture was sent again, so that parts of it can be repainted. */
function refill(s: Surf) {
  if (!s.blank || !s.redo) return;
  s.blank = false;
  s.x.setTransform(1, 0, 0, 1, 0, 0);
  replayPart(s.redo.ops, s.x, new Map(), s.redo.part);
}
// In Chromium the first few pictures of a canvas each need something from the page's thread (memory to show them in), so
// they wait for whatever it is doing: new canvases are drawn into (nothing visible) while there is nothing else to do.
const CHROMIUM = 'userAgentData' in navigator, WARM = 3;
let warmTimer = 0;
function queueWarm() {
  if (warmTimer) return;
  warmTimer = setTimeout(() => {
    warmTimer = 0;
    if (pumping || pending.length) { queueWarm(); return; }
    let more = false;
    for (const s of surfaces.values()) {
      if (!s.live || s.n >= WARM) continue;
      if (more) break;
      s.n++; more = true;
      const x = s.x, a = x.globalAlpha;
      x.globalAlpha = 0; x.fillRect(0, 0, 1, 1); x.globalAlpha = a;
    }
    if (more) queueWarm();
  }, 30) as unknown as number;
}
let refillTimer = 0;
function queueRefill() {
  if (refillTimer) return;
  refillTimer = setTimeout(() => {
    refillTimer = 0;
    if (pumping || pending.length) { queueRefill(); return; }
    for (const s of surfaces.values()) if (s.blank && s.redo) { refill(s); queueRefill(); return; }
  }, 40) as unknown as number;
}

/** The new pictures of the shown surfaces drawn: a tile keeps its drawing to repaint parts of (a copy, unless it can be
 * drawn again later). */
function pictures(): [number, ImageBitmap][] {
  const out: [number, ImageBitmap][] = [];
  for (const id of drawn) {
    const s = surfaces.get(id);
    if (!s || !s.c.width || !s.c.height) continue;
    const bm = s.c.transferToImageBitmap();
    if (s.k === SurfKind.Kept && s.redo) { s.blank = true; queueRefill(); }
    else if (s.k === SurfKind.Kept) {
      const x = s.x;
      x.save(); x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'copy'; x.filter = 'none';
      x.drawImage(bm, 0, 0);
      x.restore();
    }
    out.push([id, bm]);
  }
  drawn.clear();
  return out;
}

/** Frames waiting to be drawn: those that arrive while one is drawn are drawn together after it, and only the last
 * pictures are sent, so the worker never falls behind a main thread that posts faster than it draws. */
const pending: FrameMsg[] = [];
const tasks = new MessageChannel();
let woken: (() => void) | null = null;
tasks.port1.onmessage = () => { const w = woken; woken = null; w?.(); };
/** Resolves in a new task (not clamped as nested timers are). */
function nextTask() { return new Promise<void>(r => { woken = r; tasks.port2.postMessage(0); }); }
let pumping = false;
async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (pending.length) {
      // let the frames already sent arrive, to draw them all at once
      await nextTask();
      for (const m of pending) {
        if (m.faces) { await withTimeout(Promise.all(m.faces.map(k => faceOf(k).done)), 4000); m.faces = undefined; }
        if (m.checks) { await verify(m.checks); m.checks = undefined; }
      }
      const batch = pending.splice(0);
      // the last frame of the batch that redraws each surface whole
      let skip: Map<number, number> | null = null;
      if (batch.length > 1) {
        skip = new Map();
        batch.forEach((m, i) => { for (const j of m.jobs) if (j.whole) skip!.set(j.id, i); });
      }
      for (const [i, m] of batch.entries()) {
        try {
          // canvases hardly drawn into yet come last, in a task of their own: what is on screen already shows without them
          const warm = (id: number) => { const s = surfaces.get(id); return !!s && (!s.live || !CHROMIUM || s.n >= WARM); };
          const cold = m.jobs.filter(j => !warm(j.id));
          if (cold.length && cold.length < m.jobs.length) {
            draw({ ...m, jobs: m.jobs.filter(j => warm(j.id)), free: undefined }, skip, i, true);
            await nextTask();
            draw({ ...m, jobs: cold, surf: undefined, imgs: undefined }, skip, i);
          } else draw(m, skip, i);
        } catch (err) { console.error('raster worker', err); failed = true; }
      }
      const bms = pictures();
      scope.postMessage({ t: 'ack', n: batch[batch.length - 1].n, at: performance.timeOrigin + performance.now(), bms, failed } satisfies AckMsg, bms.map(b => b[1]));
      failed = false;
    }
  } finally { pumping = false; }
}

scope.onmessage = (e: MessageEvent) => {
  const m = e.data as FrameMsg | FaceMsg | { t: 'caps' } | { t: 'go'; again?: boolean };
  if (m.t === 'caps') { scope.postMessage({ t: 'caps', ok }); return; }
  if (m.t === 'face') { void addFace(m); return; }
  if (m.t === 'go') { const g = goOn; goOn = null; g?.(!!m.again); return; }
  pending.push(m);
  void pump();
};

// what this worker can do: draw text with the page's web fonts into canvases it was handed
let ok = false;
try { ok = typeof OffscreenCanvas !== 'undefined' && 'transferToImageBitmap' in OffscreenCanvas.prototype && !!new OffscreenCanvas(1, 1).getContext('2d') && typeof FontFace !== 'undefined' && !!scope.fonts; } catch { ok = false; }
