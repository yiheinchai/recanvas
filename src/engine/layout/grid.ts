// CSS Grid layout: placement (lines, names, areas, auto flow) and track sizing (simplified where items span several
// flexible tracks). Subgrid and masonry are not supported.

import { Box } from './box';
import { type Space, layoutBox, resolveEdges, resolveWidth, preferredWidth, resolveHeight, clampW, clampH, bpW, bpH, minContent, maxContent, rl, lt, applyRelative } from './layout';
import { rootEm, parseLen, splitWS, type LenCtx } from '../css/values';

type TrackSize =
  | { k: 'fixed'; v: (basis: number) => number }
  | { k: 'fr'; fr: number; min: TrackMin }
  | { k: 'auto' } | { k: 'min-content' } | { k: 'max-content' }
  | { k: 'minmax'; min: TrackMin; max: TrackSize }
  | { k: 'fit'; limit: (basis: number) => number };
type TrackMin = { k: 'fixed'; v: (b: number) => number } | { k: 'auto' } | { k: 'min-content' } | { k: 'max-content' };

type Lines = Map<string, number[]>;
interface ParsedTracks { tracks: TrackSize[]; autoRepeat: { tracks: TrackSize[]; fill: boolean } | null; autoRepeatAt: number; lines: Lines }

function parseTrack(t: string, ctx: LenCtx): TrackSize {
  const lt_ = t.toLowerCase();
  if (lt_ === 'auto') return { k: 'auto' };
  if (lt_ === 'min-content') return { k: 'min-content' };
  if (lt_ === 'max-content') return { k: 'max-content' };
  const fr = /^([\d.]+)fr$/.exec(lt_);
  if (fr) return { k: 'fr', fr: parseFloat(fr[1]), min: { k: 'auto' } };
  if (lt_.startsWith('minmax(')) {
    const inner = t.slice(7, -1);
    const parts = splitTop(inner);
    const mn = parseTrack(parts[0].trim(), ctx);
    const mx = parseTrack(parts[1].trim(), ctx);
    const min: TrackMin = mn.k === 'fixed' ? mn : mn.k === 'min-content' ? mn : mn.k === 'max-content' ? mn : { k: 'auto' };
    if (mx.k === 'fr') return { k: 'fr', fr: mx.fr, min };
    return { k: 'minmax', min, max: mx };
  }
  if (lt_.startsWith('fit-content(')) { const l = parseLen(t.slice(12, -1), ctx); return { k: 'fit', limit: b => rl(l ?? 0, b) }; }
  const l = parseLen(t, ctx);
  if (l != null) return { k: 'fixed', v: b => rl(l, b) };
  return { k: 'auto' };
}
function splitTop(s: string): string[] {
  const out: string[] = []; let d = 0, cur = '';
  for (const c of s) { if (c === '(') d++; if (c === ')') d--; if (c === ',' && d === 0) { out.push(cur); cur = ''; continue; } cur += c; }
  out.push(cur); return out;
}

/** `[name] 1fr [other]` as tokens: names keep their brackets. */
function trackTokens(v: string): string[] { return splitWS(v.replace(/\[\s*([^\]]*?)\s*\]/g, (_m, n: string) => ` [${n.replace(/\s+/g, '|')}] `)); }

function parseTemplate(v: string, ctx: LenCtx): ParsedTracks {
  const res: ParsedTracks = { tracks: [], autoRepeat: null, autoRepeatAt: -1, lines: new Map() };
  if (!v || v === 'none' || v === 'subgrid') return res;
  const add = (list: string[]) => {
    for (const t of list) {
      if (t[0] === '[') { for (const n of t.slice(1, -1).split('|')) if (n) addLine(res.lines, n, res.tracks.length); } else res.tracks.push(parseTrack(t, ctx));
    }
  };
  for (const tok of trackTokens(v)) {
    const m = /^repeat\((.*)\)$/i.exec(tok);
    if (!m) { add([tok]); continue; }
    const [cnt, ...rest] = splitTop(m[1]);
    const list = trackTokens(rest.join(',').trim());
    const c = cnt.trim().toLowerCase();
    if (c === 'auto-fill' || c === 'auto-fit') { res.autoRepeat = { tracks: list.filter(x => x[0] !== '[').map(x => parseTrack(x, ctx)), fill: c === 'auto-fill' }; res.autoRepeatAt = res.tracks.length; }
    else { const n = parseInt(c, 10) || 1; for (let i = 0; i < n; i++) add(list); }
  }
  return res;
}
function addLine(m: Lines, name: string, at: number) { const l = m.get(name); if (l) l.push(at); else m.set(name, [at]); }

interface Areas { cols: number; rows: number; colLines: Lines; rowLines: Lines }
/** `grid-template-areas`: how large a grid it makes, and the lines `name-start` and `name-end` of each area. */
function parseAreas(v: string): Areas {
  const r: Areas = { cols: 0, rows: 0, colLines: new Map(), rowLines: new Map() };
  if (!v || v === 'none') return r;
  const rows = (v.match(/"[^"]*"|'[^']*'/g) ?? []).map(x => x.slice(1, -1).trim().split(/\s+/));
  const at = new Map<string, [number, number, number, number]>();
  rows.forEach((cells, y) => cells.forEach((n, x) => {
    if (/^\.+$/.test(n)) return;
    const a = at.get(n);
    if (!a) at.set(n, [x, y, x + 1, y + 1]); else { a[0] = Math.min(a[0], x); a[1] = Math.min(a[1], y); a[2] = Math.max(a[2], x + 1); a[3] = Math.max(a[3], y + 1); }
  }));
  for (const [n, a] of at) { addLine(r.colLines, `${n}-start`, a[0]); addLine(r.colLines, `${n}-end`, a[2]); addLine(r.rowLines, `${n}-start`, a[1]); addLine(r.rowLines, `${n}-end`, a[3]); }
  r.rows = rows.length; r.cols = Math.max(0, ...rows.map(c => c.length));
  return r;
}

function expandAutoRepeat(p: ParsedTracks, avail: number | null, gap: number): TrackSize[] {
  if (!p.autoRepeat) return p.tracks;
  const fixedSize = (t: TrackSize, b: number): number => t.k === 'fixed' ? t.v(b) : t.k === 'minmax' ? (t.max.k === 'fixed' ? t.max.v(b) : t.min.k === 'fixed' ? t.min.v(b) : 0) : t.k === 'fr' && t.min.k === 'fixed' ? t.min.v(b) : 0;
  const base = p.tracks.reduce((a, t) => a + fixedSize(t, avail ?? 0), 0);
  const repSize = p.autoRepeat.tracks.reduce((a, t) => a + fixedSize(t, avail ?? 0), 0);
  let n = 1;
  if (avail != null && repSize > 0) {
    const room = avail - base - gap * Math.max(0, p.tracks.length);
    n = Math.max(1, Math.floor((room + gap) / (repSize + gap * p.autoRepeat.tracks.length)));
  }
  const out = [...p.tracks];
  const rep: TrackSize[] = [];
  for (let i = 0; i < n; i++) rep.push(...p.autoRepeat.tracks);
  out.splice(p.autoRepeatAt, 0, ...rep);
  return out;
}

interface GItem { box: Box; col: number; colSpan: number; row: number; rowSpan: number }

interface LineRef { span: number | null; line: number | null; name: string | null }
const lineRefs = new Map<string, LineRef>();
function parseLine(v: string): LineRef {
  let r = lineRefs.get(v);
  if (!r) {
    r = { span: null, line: null, name: null };
    const t = v.trim();
    if (t !== 'auto') {
      let span = false;
      for (const x of t.split(/\s+/)) { if (/^span$/i.test(x)) span = true; else if (/^[+-]?\d+$/.test(x)) r.line = parseInt(x, 10); else r.name = x; }
      if (span) { r.span = r.line ?? 1; r.line = null; }
    }
    lineRefs.set(v, r);
  }
  return r;
}
/** The 0-based index of a line in a grid of `count` tracks. */
function lineAt(r: LineRef, end: boolean, count: number, lines: Lines): number | null {
  if (r.span != null) return null;
  if (r.name) {
    // (a bare name means the area of that name before a line called so)
    const at = (r.line == null ? lines.get(`${r.name}-${end ? 'end' : 'start'}`) : null) ?? lines.get(r.name);
    if (!at) return r.line == null || r.line > 0 ? count + (r.line ?? 1) : null;
    const n = r.line ?? 1;
    return n > 0 ? at[n - 1] ?? count + n - at.length : at[at.length + n] ?? 0;
  }
  if (!r.line) return null;
  return r.line > 0 ? r.line - 1 : Math.max(0, count + 1 + r.line);
}

function place(box: Box, items: Box[], nCols: number, nRows: number, colLines: Lines, rowLines: Lines): { items: GItem[]; cols: number; rows: number } {
  const out: GItem[] = [];
  const occ: boolean[][] = [];
  const free = (r: number, c: number, rs: number, cs: number) => { for (let i = r; i < r + rs; i++) for (let j = c; j < c + cs; j++) if (occ[i]?.[j]) return false; return true; };
  const put = (p: { b: Box; c: Span; r: Span }, r: number, c: number) => {
    for (let i = r; i < r + p.r.span; i++) { const o = (occ[i] ||= []); for (let j = c; j < c + p.c.span; j++) o[j] = true; }
    out.push({ box: p.b, col: c, colSpan: p.c.span, row: r, rowSpan: p.r.span });
  };
  type Span = { start: number | null; span: number };
  const resolve = (startV: string, endV: string, count: number, lines: Lines): Span => {
    if (startV === 'auto' && endV === 'auto') return { start: null, span: 1 };
    const s = parseLine(startV), e = parseLine(endV);
    let a = lineAt(s, false, count, lines), b = lineAt(e, true, count, lines);
    if (a != null && b != null) { if (a > b) [a, b] = [b, a]; return { start: a, span: Math.max(1, b - a) }; }
    if (a != null) return { start: a, span: e.span ?? 1 };
    if (b != null) { const n = s.span ?? 1; return { start: Math.max(0, b - n), span: n }; }
    return { start: null, span: s.span ?? e.span ?? 1 };
  };
  const flow = box.style.gridAutoFlow, dense = flow.includes('dense'), byCol = flow.startsWith('column');
  let cols = nCols;
  const all = items.map(b => {
    const st = b.style;
    const p = { b, c: resolve(st.gridColumnStart, st.gridColumnEnd, nCols, colLines), r: resolve(st.gridRowStart, st.gridRowEnd, nRows, rowLines) };
    if (!byCol || p.c.start != null) cols = Math.max(cols, (p.c.start ?? 0) + p.c.span);
    return p;
  });
  let rows = Math.max(1, nRows, ...(byCol ? all.map(p => (p.r.start ?? 0) + p.r.span) : []));
  for (const p of all) if (p.c.start != null && p.r.start != null) put(p, p.r.start, p.c.start);
  // locked to a line of the axis items flow along
  for (const p of all) {
    if (p.c.start != null && p.r.start != null) continue;
    if (!byCol && p.r.start != null) { let c = 0; while (!free(p.r.start, c, p.r.span, p.c.span)) c++; put(p, p.r.start, c); cols = Math.max(cols, c + p.c.span); }
    else if (byCol && p.c.start != null) { let r = 0; while (!free(r, p.c.start, p.r.span, p.c.span)) r++; put(p, r, p.c.start); rows = Math.max(rows, r + p.r.span); }
  }
  let cr = 0, cc = 0;
  for (const p of all) {
    if (byCol ? p.c.start != null : p.r.start != null) continue;
    if (dense) { cr = 0; cc = 0; }
    let r = cr, c = cc;
    if (byCol) {
      if (p.r.start != null) { if (p.r.start < cr) c++; r = p.r.start; while (!free(r, c, p.r.span, p.c.span)) c++; }
      else while (r + p.r.span > rows || !free(r, c, p.r.span, p.c.span)) { r++; if (r + p.r.span > rows) { r = 0; c++; } }
      cols = Math.max(cols, c + p.c.span);
      cr = r + p.r.span; cc = c;
    } else {
      if (p.c.start != null) { if (p.c.start < cc) r++; c = p.c.start; while (!free(r, c, p.r.span, p.c.span)) r++; }
      else while (c + p.c.span > cols || !free(r, c, p.r.span, p.c.span)) { c++; if (c + p.c.span > cols) { c = 0; r++; } }
      cr = r; cc = c + p.c.span;
    }
    put(p, r, c);
  }
  return { items: out, cols: Math.max(cols, ...out.map(i => i.col + i.colSpan)), rows: Math.max(0, ...out.map(i => i.row + i.rowSpan)) };
}

/** The columns of a grid and where its items go. */
function columnsOf(box: Box, items: Box[], avail: number | null, gapPx: number, ctx: LenCtx): { tracks: TrackSize[]; pl: ReturnType<typeof place>; rowsAt: ParsedTracks; areas: Areas } {
  const s = box.style;
  const pc = parseTemplate(s.gridTemplateColumns, ctx), pr = parseTemplate(s.gridTemplateRows, ctx), areas = parseAreas(s.gridTemplateAreas);
  let tracks = [...expandAutoRepeat(pc, avail, gapPx)];
  const added = tracks.length - pc.tracks.length;
  for (const [n, l] of areas.colLines) if (!pc.lines.has(n)) pc.lines.set(n, l);
  for (const [n, l] of areas.rowLines) if (!pr.lines.has(n)) pr.lines.set(n, l);
  const explicit = Math.max(tracks.length, areas.cols);
  const pl = place(box, items, Math.max(1, explicit), Math.max(pr.tracks.length, areas.rows), pc.lines, pr.lines);
  // auto-fit: repeated tracks nothing is in are dropped
  if (pc.autoRepeat && !pc.autoRepeat.fill && pc.autoRepeatAt + added === tracks.length) {
    const used = Math.max(pc.autoRepeatAt, 1, ...pl.items.map(i => i.col + i.colSpan));
    if (used < tracks.length) { tracks = tracks.slice(0, used); pl.cols = used; }
  }
  const auto = splitWS(s.gridAutoColumns).map(t => parseTrack(t, ctx));
  for (let i = 0; tracks.length < Math.max(pl.cols, areas.cols); i++) tracks.push(auto[i % auto.length]);
  return { tracks, pl, rowsAt: pr, areas };
}

function gap(v: unknown, basis: number) { return v === 'normal' ? 0 : rl(v as Parameters<typeof rl>[0], basis); }

/** What an item asks of the tracks it is in: its min-content or max-content size, or the least it can do with ('auto'). */
type Contribution = 'min' | 'max' | 'auto';
/** A width with nothing in it: for an item whose min-width is set, or that scrolls, its content does not count. */
function leastWidth(it: GItem, flexible: boolean): number {
  const b = it.box, s = b.style, m = b.ml + b.mr;
  const own = typeof s.width === 'number' || (typeof s.width === 'object' && s.width !== null && 'px' in s.width && s.width.pct === 0) || s.width === 'min-content' || s.width === 'max-content';
  if (own || (s.minWidth === 'auto' && (s.overflowX === 'visible' || s.overflowX === 'clip') && !(flexible && it.colSpan > 1))) return minContent(b) + m;
  return Math.min(minContent(b), Math.max(bpW(b), s.minWidth === 'auto' ? 0 : resolveWidth(b, s.minWidth, 0) ?? 0)) + m;
}

function sizeTracks(tracks: TrackSize[], avail: number | null, gapPx: number, items: GItem[], axis: 'col' | 'row', contrib: (it: GItem, kind: Contribution) => number, stretchAuto: boolean): number[] {
  const n = tracks.length;
  const base = new Array(n).fill(0);
  const limit = new Array(n).fill(Infinity);
  const basis = avail ?? 0;
  const minOf = (t: TrackSize): TrackMin => t.k === 'fr' ? t.min : t.k === 'minmax' ? t.min : t.k === 'fixed' ? t : t.k === 'min-content' ? t : t.k === 'max-content' ? t : { k: 'auto' };
  const maxOf = (t: TrackSize): TrackSize => t.k === 'minmax' ? t.max : t;
  for (let i = 0; i < n; i++) {
    const mn = minOf(tracks[i]); const mx = maxOf(tracks[i]);
    base[i] = mn.k === 'fixed' ? mn.v(basis) : 0;
    if (mx.k === 'fixed') limit[i] = Math.max(base[i], mx.v(basis));
    else if (mx.k === 'fr') limit[i] = Infinity;
    else limit[i] = -1; // to be set from content
  }
  const pos = (it: GItem) => axis === 'col' ? it.col : it.row;
  const span = (it: GItem) => axis === 'col' ? it.colSpan : it.rowSpan;
  // single-span items
  for (const it of items) {
    if (span(it) !== 1) continue;
    const i = pos(it); if (i >= n) continue;
    const t = tracks[i]; const mn = minOf(t); const mx = maxOf(t);
    if (t.k === 'fr' && mn.k !== 'auto' && mn.k !== 'min-content' && mn.k !== 'max-content') continue;
    if (mn.k === 'auto' || mn.k === 'min-content') base[i] = Math.max(base[i], contrib(it, mn.k === 'auto' ? 'auto' : 'min'));
    else if (mn.k === 'max-content') base[i] = Math.max(base[i], contrib(it, 'max'));
    if (mx.k === 'auto' || mx.k === 'max-content') limit[i] = Math.max(limit[i], contrib(it, 'max'));
    else if (mx.k === 'min-content') limit[i] = Math.max(limit[i], contrib(it, 'min'));
    else if (mx.k === 'fit') limit[i] = Math.max(limit[i], Math.min(contrib(it, 'max'), mx.limit(basis)));
  }
  // items over several tracks, those over fewer first, and those over a flexible track last (they grow only those)
  const over = items.filter(it => span(it) > 1).map(it => {
    const s0 = pos(it), idx: number[] = [];
    for (let i = s0; i < Math.min(n, s0 + span(it)); i++) idx.push(i);
    return { it, idx, flex: idx.some(i => tracks[i].k === 'fr'), gaps: gapPx * (idx.length - 1) };
  }).filter(o => o.idx.length).sort((a, b) => Number(a.flex) - Number(b.flex) || (a.flex ? 0 : span(a.it) - span(b.it)));
  const intrinsic = (t: { k: string }) => t.k === 'auto' || t.k === 'min-content' || t.k === 'max-content' || t.k === 'fit';
  /** Shares `room` out equally to `idx`, none of them above `most`, then to `more`; into `plan`, which keeps the largest. */
  const share = (plan: number[], room: number, idx: number[], from: number[], most: (i: number) => number, more: number[]) => {
    if (room <= 1e-6 || !idx.length) return;
    const add = new Map<number, number>(idx.map(i => [i, 0]));
    let left = [...idx];
    while (room > 1e-6 && left.length) {
      const each = room / left.length;
      let used = 0;
      left = left.filter(i => { const can = most(i) - from[i] - add.get(i)!, a = Math.max(0, Math.min(each, can)); add.set(i, add.get(i)! + a); used += a; return can > each; });
      room -= used;
    }
    if (room > 1e-6) for (const i of more) add.set(i, (add.get(i) ?? 0) + room / more.length);
    for (const [i, a] of add) plan[i] = Math.max(plan[i], a);
  };
  for (let a = 0, b; a < over.length; a = b) {
    for (b = a + 1; b < over.length && over[b].flex === over[a].flex && (over[a].flex || span(over[b].it) === span(over[a].it));) b++;
    const group = over.slice(a, b), sum = (o: typeof over[0], of: (i: number) => number) => o.idx.reduce((x, i) => x + of(i), 0) + o.gaps;
    const cap = (i: number) => limit[i] < 0 ? Infinity : limit[i];
    // (which tracks grow, and by which size of the items)
    const steps: [Contribution, (k: string) => boolean][] = [['auto', k => k === 'auto' || k === 'min-content' || k === 'max-content'], ['min', k => k === 'min-content' || k === 'max-content'], ['max', k => k === 'max-content']];
    for (const [kind, takes] of steps) {
      const plan = new Array(n).fill(0);
      for (const o of group) {
        const idx = o.idx.filter(i => takes(minOf(tracks[i]).k) && (!o.flex || tracks[i].k === 'fr'));
        if (!idx.length) continue;
        const grow = idx.filter(i => tracks[i].k === 'fr' || (kind === 'max' ? ['auto', 'max-content'].includes(maxOf(tracks[i]).k) : intrinsic(maxOf(tracks[i]))));
        share(plan, contrib(o.it, kind) - sum(o, i => base[i]), idx, base, cap, grow.length ? grow : idx);
      }
      for (let i = 0; i < n; i++) if (plan[i]) { base[i] += plan[i]; if (limit[i] >= 0 && limit[i] < base[i]) limit[i] = base[i]; }
    }
    if (over[a].flex) continue;
    const free = new Set([...Array(n).keys()].filter(i => limit[i] < 0));
    for (const kind of ['min', 'max'] as const) {
      const plan = new Array(n).fill(0), now = (i: number) => limit[i] < 0 ? base[i] : limit[i];
      const from = limit.map((_, i) => now(i));
      for (const o of group) {
        const idx = o.idx.filter(i => { const m = maxOf(tracks[i]); return kind === 'min' ? intrinsic(m) : m.k === 'auto' || m.k === 'max-content' || m.k === 'fit'; });
        share(plan, contrib(o.it, kind) - sum(o, now), idx, from, i => limit[i] < 0 || (kind === 'max' && free.has(i)) ? Infinity : limit[i], idx);
      }
      for (let i = 0; i < n; i++) if (plan[i]) {
        limit[i] = from[i] + plan[i];
        const m = maxOf(tracks[i]); if (m.k === 'fit') limit[i] = Math.max(from[i], Math.min(limit[i], m.limit(basis)));
      } else if (limit[i] < 0 && over.slice(a, b).some(o => o.idx.includes(i))) limit[i] = base[i];
    }
  }
  for (let i = 0; i < n; i++) { if (limit[i] < 0) limit[i] = base[i]; if (limit[i] < base[i]) limit[i] = base[i]; }
  const sizes = [...base];
  const totalGap = gapPx * Math.max(0, n - 1);
  if (avail != null) {
    // maximize tracks (non-fr) toward growth limits
    let free = avail - totalGap - sizes.reduce((a, b) => a + b, 0);
    const growable = [...Array(n).keys()].filter(i => tracks[i].k !== 'fr' && limit[i] !== Infinity && limit[i] > sizes[i]);
    while (free > 1e-6 && growable.length) {
      const each = free / growable.length;
      let used = 0;
      for (let k = growable.length - 1; k >= 0; k--) {
        const i = growable[k];
        const add = Math.min(each, limit[i] - sizes[i]);
        sizes[i] += add; used += add;
        if (sizes[i] >= limit[i] - 1e-9) growable.splice(k, 1);
      }
      free -= used;
      if (used < 1e-9) break;
    }
    // flexible tracks
    const frIdx = [...Array(n).keys()].filter(i => tracks[i].k === 'fr');
    if (frIdx.length) {
      let leftover = avail - totalGap - sizes.reduce((a, b, i) => a + (tracks[i].k === 'fr' ? 0 : b), 0);
      let flexIdx = [...frIdx];
      let frSize = 0;
      for (let iter = 0; iter < 10; iter++) {
        const sumFr = flexIdx.reduce((a, i) => a + (tracks[i] as { fr: number }).fr, 0);
        frSize = leftover / Math.max(sumFr, 1);
        const viol = flexIdx.filter(i => (tracks[i] as { fr: number }).fr * frSize < base[i]);
        if (!viol.length) break;
        for (const i of viol) { leftover -= base[i]; sizes[i] = base[i]; }
        flexIdx = flexIdx.filter(i => !viol.includes(i));
      }
      for (const i of flexIdx) sizes[i] = Math.max(base[i], (tracks[i] as { fr: number }).fr * frSize);
    } else if (stretchAuto) {
      const autoIdx = [...Array(n).keys()].filter(i => { const t = maxOf(tracks[i]); return t.k === 'auto'; });
      const free2 = avail - totalGap - sizes.reduce((a, b) => a + b, 0);
      if (free2 > 0 && autoIdx.length) for (const i of autoIdx) sizes[i] += free2 / autoIdx.length;
    }
  } else {
    // indefinite: fr tracks sized to max-content contributions
    let one = 0;
    for (let i = 0; i < n; i++) if (tracks[i].k === 'fr') one = Math.max(one, base[i] / Math.max(1, (tracks[i] as { fr: number }).fr));
    for (const it of items) if (span(it) === 1 && tracks[pos(it)]?.k === 'fr') one = Math.max(one, contrib(it, 'max') / Math.max(1, (tracks[pos(it)] as { fr: number }).fr));
    for (let i = 0; i < n; i++) if (tracks[i].k === 'fr') sizes[i] = Math.max(base[i], one * (tracks[i] as { fr: number }).fr);
    else if (limit[i] !== Infinity) sizes[i] = Math.max(sizes[i], limit[i]);
  }
  return sizes.map(s => lt(s));
}

const inOrder = (kids: Box[]) => (kids.some(k => k.style.order) ? kids.map((b, i) => ({ b, i })).sort((a, b) => a.b.style.order - b.b.style.order || a.i - b.i).map(x => x.b) : kids);

export function gridIntrinsic(box: Box): { min: number; max: number } {
  const s = box.style;
  const ctx = { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: innerWidth, vh: innerHeight };
  const kids = box.children.filter(c => !c.isPositioned);
  for (const k of kids) resolveEdges(k, 0);
  const g = gap(s.columnGap, 0);
  const { tracks, pl } = columnsOf(box, inOrder(kids), null, g, ctx);
  const contribMin = (it: GItem) => minContent(it.box) + it.box.ml + it.box.mr;
  const contribMax = (it: GItem) => maxContent(it.box) + it.box.ml + it.box.mr;
  const mins = sizeTracks(tracks, 0, g, pl.items, 'col', (it) => contribMin(it), false);
  const maxs = sizeTracks(tracks, null, g, pl.items, 'col', (it, k) => k === 'max' ? contribMax(it) : contribMin(it), false);
  const sumMin = mins.reduce((a, b) => a + b, 0) + g * Math.max(0, tracks.length - 1);
  const sumMax = maxs.reduce((a, b) => a + b, 0) + g * Math.max(0, tracks.length - 1);
  return { min: sumMin, max: Math.max(sumMin, sumMax) };
}

export function layoutGrid(box: Box, space: Space) {
  const s = box.style;
  let w: number;
  if (space.forcedW != null) w = space.forcedW;
  else {
    const sw = preferredWidth(box, space.cbW, space.cbH);
    if (sw != null) w = sw;
    else if (space.shrink || box.outer === 'inline' || box.isPositioned || box.el?.localName === 'button') {
      const avail = (space.availW ?? space.cbW) - box.ml - box.mr;
      w = Math.min(Math.max(minContent(box), avail), maxContent(box));
    } else w = space.cbW - box.ml - box.mr;
    w = clampW(box, w, space.cbW);
    if (box.outer === 'block' && !space.shrink && !box.isPositioned) {
      const free = space.cbW - w - box.ml - box.mr;
      if (s.marginLeft === 'auto' && s.marginRight === 'auto') { box.ml += lt(Math.max(0, free) / 2); box.mr = space.cbW - w - box.ml; }
      else if (s.marginLeft === 'auto') box.ml += Math.max(0, free);
    }
  }
  box.w = w;
  const cw = w - bpW(box);
  const specH = space.forcedH ?? resolveHeight(box, s.height, space.cbH);
  const ch = specH != null ? Math.max(0, specH - bpH(box)) : null;
  const ctx = { fontSize: s.fontSize, rootFontSize: rootEm.px, vw: innerWidth, vh: innerHeight };
  const colGap = gap(s.columnGap, cw), rowGap = gap(s.rowGap, ch ?? 0);
  const kids = box.children.filter(c => !c.isPositioned);
  for (const k of kids) resolveEdges(k, cw);
  const { tracks: colTracks, pl, rowsAt: pr, areas } = columnsOf(box, inOrder(kids), cw, colGap, ctx);
  const jItems = s.justifyItems;
  const colSizes = sizeTracks(colTracks, cw, colGap, pl.items, 'col',
    (it, k) => (k === 'auto' ? leastWidth(it, colTracks.slice(it.col, it.col + it.colSpan).some(t => t.k === 'fr')) : (k === 'min' ? minContent(it.box) : maxContent(it.box)) + it.box.ml + it.box.mr), s.justifyContent === 'normal' || s.justifyContent === 'stretch');
  const colPos: number[] = [];
  {
    const used = colSizes.reduce((a, b) => a + b, 0) + colGap * Math.max(0, colSizes.length - 1);
    const free = cw - used;
    let start = 0, between = 0;
    const jc = s.justifyContent;
    if (jc === 'center') start = free / 2; else if (jc === 'end' || jc === 'flex-end') start = free;
    else if (jc === 'space-between' && colSizes.length > 1) between = Math.max(0, free) / (colSizes.length - 1);
    else if (jc === 'space-around') { between = Math.max(0, free) / colSizes.length; start = between / 2; }
    else if (jc === 'space-evenly') { between = Math.max(0, free) / (colSizes.length + 1); start = between; }
    let x = start;
    for (const cs_ of colSizes) { colPos.push(lt(x)); x += cs_ + colGap + between; }
  }
  const areaW = (it: GItem) => { const e = Math.min(colSizes.length, it.col + it.colSpan); return colPos[e - 1] + colSizes[e - 1] - colPos[it.col]; };
  // lay out items at their column widths to get heights
  const justifyOf = (b: Box) => { let j = b.style.justifySelf; if (j === 'auto') j = jItems; return j === 'normal' ? (b.inner === 'replaced' ? 'start' : 'stretch') : j; };
  const alignOfG = (b: Box) => { let a = b.style.alignSelf; if (a === 'auto') a = s.alignItems; return a === 'normal' ? (b.style.aspectRatio != null ? 'start' : 'stretch') : a; };
  const itemW = (it: GItem) => {
    const b = it.box; const aw = areaW(it);
    const sw = preferredWidth(b, aw, null);
    if (sw != null) return clampW(b, sw, aw);
    const j = justifyOf(b);
    if (j === 'stretch' && b.style.marginLeft !== 'auto' && b.style.marginRight !== 'auto') return clampW(b, aw - b.ml - b.mr, aw);
    return clampW(b, Math.min(Math.max(minContent(b), aw - b.ml - b.mr), maxContent(b)), aw);
  };
  for (const it of pl.items) layoutBox(it.box, { cbW: areaW(it), cbH: null, forcedW: itemW(it) });
  // rows
  const rowTracks: TrackSize[] = [...expandAutoRepeat(pr, ch, rowGap)];
  const autoRows = splitWS(s.gridAutoRows).map(t => parseTrack(t, ctx));
  let ar = 0;
  while (rowTracks.length < Math.max(pl.rows, areas.rows)) rowTracks.push(autoRows[ar++ % autoRows.length]);
  const rowSizes = sizeTracks(rowTracks, ch, rowGap, pl.items, 'row', (it, kind) => {
    const b = it.box, m = b.mt + b.mb, bs = b.style;
    // an item that may shrink (min-height set, or it scrolls) asks for no more than its minimum height
    if (kind === 'auto' && bs.height === 'auto' && (bs.minHeight !== 'auto' || (bs.overflowY !== 'visible' && bs.overflowY !== 'clip'))) return Math.max(bpH(b), bs.minHeight === 'auto' ? 0 : resolveHeight(b, bs.minHeight, null) ?? 0) + m;
    return b.h + m;
  }, s.alignContent === 'normal' || s.alignContent === 'stretch');
  const rowPos: number[] = [];
  {
    const used = rowSizes.reduce((a, b) => a + b, 0) + rowGap * Math.max(0, rowSizes.length - 1);
    const free = ch != null ? ch - used : 0;
    let start = 0, between = 0;
    const ac = s.alignContent;
    if (ac === 'center') start = free / 2; else if (ac === 'end' || ac === 'flex-end') start = free;
    else if (ac === 'space-between' && rowSizes.length > 1) between = Math.max(0, free) / (rowSizes.length - 1);
    else if (ac === 'space-around') { between = Math.max(0, free) / rowSizes.length; start = between / 2; }
    else if (ac === 'space-evenly') { between = Math.max(0, free) / (rowSizes.length + 1); start = between; }
    let y = start;
    for (const rs of rowSizes) { rowPos.push(lt(y)); y += rs + rowGap + between; }
  }
  const areaH = (it: GItem) => { const e = Math.min(rowSizes.length, it.row + it.rowSpan); return e > 0 ? rowPos[e - 1] + rowSizes[e - 1] - rowPos[it.row] : 0; };
  const cl = box.bl + box.pl, ct = box.bt + box.pt;
  box.baseline = null;
  for (const it of pl.items) {
    const b = it.box;
    const aw = areaW(it), ah = areaH(it);
    const a = alignOfG(b);
    if (a === 'stretch' && b.style.height === 'auto' && b.style.marginTop !== 'auto' && b.style.marginBottom !== 'auto') {
      const hh = clampH(b, ah - b.mt - b.mb, ah);
      layoutBox(b, { cbW: aw, cbH: ah, forcedW: b.w, forcedH: hh });
    }
    const j = justifyOf(b);
    let x = colPos[it.col] + b.ml;
    if (j === 'center') x = colPos[it.col] + (aw - b.w - b.ml - b.mr) / 2 + b.ml;
    else if (j === 'end' || j === 'right' || j === 'flex-end') x = colPos[it.col] + aw - b.w - b.mr;
    let y = rowPos[it.row] + b.mt;
    if (a === 'center') y = rowPos[it.row] + (ah - b.h - b.mt - b.mb) / 2 + b.mt;
    else if (a === 'end' || a === 'flex-end') y = rowPos[it.row] + ah - b.h - b.mb;
    // auto margins take what is left before alignment does
    const bs = b.style, fx = aw - b.w - b.ml - b.mr, fy = ah - b.h - b.mt - b.mb;
    if (bs.marginLeft === 'auto' || bs.marginRight === 'auto') x = colPos[it.col] + b.ml + (fx > 0 && bs.marginLeft === 'auto' ? (bs.marginRight === 'auto' ? fx / 2 : fx) : 0);
    if (bs.marginTop === 'auto' || bs.marginBottom === 'auto') y = rowPos[it.row] + b.mt + (fy > 0 && bs.marginTop === 'auto' ? (bs.marginBottom === 'auto' ? fy / 2 : fy) : 0);
    b.x = cl + lt(x); b.y = ct + lt(y);
    if (b.style.position === 'relative') applyRelative(b, aw, ah);
    if (box.baseline == null && it.row === 0 && b.baseline != null) box.baseline = b.y + b.baseline;
  }
  const contentH = rowSizes.length ? rowPos[rowPos.length - 1] + rowSizes[rowSizes.length - 1] : 0;
  let h = specH ?? contentH + bpH(box);
  if (space.forcedH == null) h = clampH(box, h, space.cbH);
  box.h = h;
  box.lastBaseline = box.baseline;
}
