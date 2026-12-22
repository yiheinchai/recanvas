// Table layout (automatic algorithm, simplified).

import { viewRoot } from '../host';
import { Box, buildGen, type Edge } from './box';
import { layoutGen, type Space, layoutBox, resolveEdges, resolveWidth, resolveHeight, clampW, clampH, bpW, bpH, contentMin, maxContent, lt } from './layout';

interface Cell { box: Box; row: number; col: number; colSpan: number; rowSpan: number }

interface Grid { rows: Box[]; cells: Cell[]; nCols: number; captions: Box[]; outer?: [number, number, number, number] }
/** What each table was found to hold: asked for several times in each layout, and again in the next. */
const grids = new WeakMap<Box, { gen: number; styles: number; grid: Grid }>();
let styles = 0;
/** The style of a row or cell changed in place, and maybe its borders. */
export function cellRestyled() { styles++; }
function collect(t: Box): Grid {
  const k = grids.get(t);
  if (k && (k.gen === layoutGen || (t.gen < buildGen && k.styles === styles))) return k.grid;
  const grid = collectNow(t);
  grids.set(t, { gen: layoutGen, styles, grid });
  return grid;
}
function collectNow(table: Box): Grid {
  const rows: Box[] = [];
  const captions: Box[] = [];
  const head: Box[] = [], body: Box[] = [], foot: Box[] = [];
  for (const c of table.children) {
    if (c.isPositioned) continue;
    if (c.inner === 'caption') { captions.push(c); continue; }
    if (c.inner === 'row-group') {
      const d = c.style.display;
      const target = d === 'table-header-group' ? head : d === 'table-footer-group' ? foot : body;
      for (const r of c.children) if (r.inner === 'row') target.push(r);
    } else if (c.inner === 'row') body.push(c);
  }
  rows.push(...head, ...body, ...foot);
  const cells: Cell[] = [];
  // (which places are taken: only a cell of several rows can be in the way of another)
  const occ: boolean[][] = [];
  let tall = false;
  let nCols = 0;
  rows.forEach((r, ri) => {
    let col = 0;
    for (const c of r.children) {
      if (c.inner !== 'cell' && c.outer !== 'block') continue;
      if (tall) while (occ[ri]?.[col]) col++;
      const a = c.el?.attrs;
      const cs = a?.has('colspan') ? Math.max(1, parseInt(a.get('colspan')!, 10) || 1) : 1;
      const rs = a?.has('rowspan') ? Math.max(1, parseInt(a.get('rowspan')!, 10) || 1) : 1;
      if (rs > 1) { tall = true; for (let i = ri; i < ri + rs; i++) { occ[i] ||= []; for (let j = col; j < col + cs; j++) occ[i][j] = true; } }
      cells.push({ box: c, row: ri, col, colSpan: cs, rowSpan: Math.min(rs, rows.length - ri) });
      col += cs;
      nCols = Math.max(nCols, col);
    }
  });
  if (table.style.borderCollapse === 'collapse') resolveCollapsed(table, rows, cells, nCols); else for (const c of cells) c.box.edges = null;
  return { rows, cells, nCols, captions };
}

const RANK = ['none', 'inset', 'groove', 'outset', 'ridge', 'dotted', 'dashed', 'solid', 'double', 'hidden'];
const NONE: Edge = { w: 0, style: 'none', color: 'transparent' };
/** The borders each cell of a table with collapsed borders ends up with. Where cells, rows, groups and the table meet, `hidden` wins,
 * then the widest, then the style, then the innermost. */
function resolveCollapsed(t: Box, rows: Box[], cells: Cell[], nCols: number) {
  // (cells share styles)
  const known = new Map<unknown, Edge[]>();
  const side = (b: Box | null | undefined, k: 0 | 1 | 2 | 3): Edge => {
    if (!b) return NONE;
    const s = b.style;
    let e = known.get(s);
    if (!e) known.set(s, e = [
      { w: s.borderTopWidth, style: s.borderTopStyle, color: s.borderTopColor }, { w: s.borderRightWidth, style: s.borderRightStyle, color: s.borderRightColor },
      { w: s.borderBottomWidth, style: s.borderBottomStyle, color: s.borderBottomColor }, { w: s.borderLeftWidth, style: s.borderLeftStyle, color: s.borderLeftColor }]);
    return e[k];
  };
  // (the edges that meet are offered one after the other; no lists, as this runs for every cell)
  let best: Edge = NONE, hidden = false;
  const start = () => { best = NONE; hidden = false; };
  const offer = (e: Edge) => {
    if (e.style === 'hidden') hidden = true;
    else if (e.w > best.w || (e.w === best.w && e.w > 0 && RANK.indexOf(e.style) > RANK.indexOf(best.style))) best = e;
  };
  const won = () => (hidden ? NONE : best);
  const at: (Cell | undefined)[][] = rows.map(() => []);
  for (const c of cells) for (let r = c.row; r < c.row + c.rowSpan; r++) for (let k = c.col; k < c.col + c.colSpan; k++) at[r][k] = c;
  const groups = rows.map(r => (r.parent !== t ? r.parent : null)), groupOf = (r: number) => groups[r] ?? null;
  for (const c of cells) {
    const last = c.row + c.rowSpan - 1, end = c.col + c.colSpan - 1, b = c.box;
    start(); offer(side(b, 0)); offer(side(at[c.row - 1]?.[c.col]?.box, 2)); offer(side(rows[c.row], 0)); offer(side(rows[c.row - 1], 2));
    if (groupOf(c.row) !== groupOf(c.row - 1) || c.row === 0) { offer(side(groupOf(c.row), 0)); offer(side(groupOf(c.row - 1), 2)); }
    if (c.row === 0) offer(side(t, 0));
    const top = won();
    start(); offer(side(b, 2)); offer(side(at[last + 1]?.[c.col]?.box, 0)); offer(side(rows[last], 2)); offer(side(rows[last + 1], 0));
    if (groupOf(last) !== groupOf(last + 1) || last === rows.length - 1) { offer(side(groupOf(last), 2)); offer(side(groupOf(last + 1), 0)); }
    if (last === rows.length - 1) offer(side(t, 2));
    const bottom = won();
    start(); offer(side(b, 3)); offer(side(at[c.row][c.col - 1]?.box, 1));
    if (c.col === 0) { offer(side(rows[c.row], 3)); offer(side(groupOf(c.row), 3)); offer(side(t, 3)); }
    const left = won();
    start(); offer(side(b, 1)); offer(side(at[c.row][end + 1]?.box, 3));
    if (end === nCols - 1) { offer(side(rows[c.row], 1)); offer(side(groupOf(c.row), 1)); offer(side(t, 1)); }
    const right = won(), was = b.edges;
    if (!was || was[0] !== top || was[1] !== right || was[2] !== bottom || was[3] !== left) b.edges = [top, right, bottom, left];
    // (a shared border is drawn by one of the two cells)
    b.lastCol = end === nCols - 1; b.lastRow = last === rows.length - 1;
  }
}

let wholeHalves: boolean | null = null;
/** A cell's share of a collapsed border: Chrome gives each side half, WebKit whole pixels (`more`: the larger part). */
export function collapsedHalf(w: number, more: boolean): number {
  if (wholeHalves === null) {
    const t = document.createElement('table');
    t.style.cssText = 'all:initial;display:table;border-collapse:collapse;position:absolute;visibility:hidden';
    const c = t.insertRow().insertCell();
    c.style.cssText = 'border:1px solid;padding:0';
    viewRoot().append(t);
    wholeHalves = c.getBoundingClientRect().left === t.getBoundingClientRect().left;
    t.remove();
  }
  return wholeHalves ? (more ? Math.ceil(w / 2) : Math.floor(w / 2)) : w / 2;
}

let byMax: boolean | null = null;
/** How a table that is narrower than its columns would like shares its width: Chrome gives each column its least width
 * and a part of what it lacks, WebKit gives each a share by its widest, and no less than its least. */
function sharesByMax(): boolean {
  if (byMax === null) {
    const h = document.createElement('div');
    h.style.cssText = 'all:initial;display:block;position:absolute;visibility:hidden';
    const i = (w: number, n: number) => `<div style="display:flex;flex-wrap:wrap">${`<i style="width:${w}px;height:1px"></i>`.repeat(n)}</div>`;
    h.innerHTML = `<table style="border-spacing:0;width:150px"><tr><td style="padding:0">${i(20, 5)}</td><td style="padding:0">${i(50, 2)}</td></tr></table>`;
    viewRoot().append(h);
    byMax = Math.abs(h.querySelector('td')!.getBoundingClientRect().width - 75) < 1;
    h.remove();
  }
  return byMax;
}

/** Widest top/right/bottom/left border along the table's outer edges. */
export function collapsedOuterEdges(t: Box): [number, number, number, number] {
  const g = collect(t), { rows, cells, nCols } = g;
  if (!cells.length) return [t.style.borderTopWidth, t.style.borderRightWidth, t.style.borderBottomWidth, t.style.borderLeftWidth];
  if (g.outer) return g.outer;
  const e: [number, number, number, number] = g.outer = [0, 0, 0, 0];
  for (const c of cells) {
    if (c.row === 0) e[0] = Math.max(e[0], c.box.edges![0].w);
    if (c.row + c.rowSpan >= rows.length) e[2] = Math.max(e[2], c.box.edges![2].w);
    if (c.col === 0) e[3] = Math.max(e[3], c.box.edges![3].w);
    if (c.col + c.colSpan >= nCols) e[1] = Math.max(e[1], c.box.edges![1].w);
  }
  return e;
}

function spacing(t: Box) { return t.style.borderCollapse === 'collapse' ? [0, 0] : [t.style.borderSpacingH, t.style.borderSpacingV]; }

function columnWidths(t: Box, cells: Cell[], nCols: number) {
  const mins = new Array(nCols).fill(0), maxs = new Array(nCols).fill(0);
  const fixed = new Array(nCols).fill(false), given = new Array(nCols).fill(0);
  for (const c of cells) {
    resolveEdges(c.box, 0);
    if (c.colSpan !== 1) continue;
    const mn = contentMin(c.box), mx = Math.max(mn, maxContent(c.box));
    mins[c.col] = Math.max(mins[c.col], mn);
    maxs[c.col] = Math.max(maxs[c.col], mx);
    const w = c.box.style.width;
    if (typeof w === 'number') { given[c.col] = Math.max(given[c.col], mn, resolveWidth(c.box, w, 0)!); fixed[c.col] = true; }
  }
  // (a column with a cell of a given width is that wide, whatever its other cells could use)
  for (let i = 0; i < nCols; i++) if (fixed[i]) maxs[i] = given[i];
  for (const c of cells) {
    if (c.colSpan === 1) continue;
    const span = [...Array(c.colSpan).keys()].map(k => c.col + k).filter(k => k < nCols);
    const [hs] = spacing(t);
    const curMin = span.reduce((a, k) => a + mins[k], 0) + hs * (span.length - 1);
    const curMax = span.reduce((a, k) => a + maxs[k], 0) + hs * (span.length - 1);
    const mn = contentMin(c.box), mx = Math.max(mn, maxContent(c.box));
    if (mn > curMin) for (const k of span) mins[k] += (mn - curMin) / span.length;
    if (mx > curMax) for (const k of span) maxs[k] += (mx - curMax) / span.length;
  }
  for (let i = 0; i < nCols; i++) maxs[i] = Math.max(maxs[i], mins[i]);
  return { mins, maxs, fixed };
}

export function tableIntrinsic(t: Box): { min: number; max: number } {
  const { cells, nCols } = collect(t);
  const { mins, maxs } = columnWidths(t, cells, nCols);
  const [hs] = spacing(t);
  const sp = hs * (nCols + 1);
  return { min: mins.reduce((a, b) => a + b, 0) + (nCols ? sp : 0), max: maxs.reduce((a, b) => a + b, 0) + (nCols ? sp : 0) };
}

export function layoutTable(t: Box, space: Space) {
  const s = t.style;
  const { rows, cells, nCols, captions } = collect(t);
  const [hs, vs] = spacing(t);
  const { mins, maxs, fixed } = columnWidths(t, cells, nCols);
  const sumMin = mins.reduce((a, b) => a + b, 0), sumMax = maxs.reduce((a, b) => a + b, 0);
  const spTotal = nCols ? hs * (nCols + 1) : 0;
  const bp = bpW(t);
  let w: number;
  const sw = space.forcedW ?? resolveWidth(t, s.width, space.cbW);
  if (sw != null) w = Math.max(sw, sumMin + spTotal + bp);
  else {
    const avail = (space.availW ?? space.cbW) - t.ml - t.mr;
    w = Math.max(sumMin + spTotal + bp, Math.min(avail, sumMax + spTotal + bp));
  }
  w = clampW(t, w, space.cbW);
  t.w = w;
  const avail = w - bp - spTotal;
  const cols = new Array(nCols).fill(0);
  if (avail >= sumMax) {
    const extra = avail - sumMax;
    const auto = [...Array(nCols).keys()].filter(i => !fixed[i]);
    const basis = auto.length ? auto : [...Array(nCols).keys()];
    const total = basis.reduce((a, i) => a + maxs[i], 0);
    for (let i = 0; i < nCols; i++) cols[i] = maxs[i];
    for (const i of basis) cols[i] += total > 0 ? (extra * maxs[i]) / total : extra / basis.length;
  } else if (avail >= sumMin) {
    // (columns with a given width have it before the others get more than their least)
    let left = avail - sumMin;
    for (const given of [true, false]) {
      const of = [...Array(nCols).keys()].filter(i => fixed[i] === given);
      const lack = of.reduce((a, i) => a + maxs[i] - mins[i], 0), r = lack > 0 ? Math.min(1, left / lack) : 0;
      if (!given && left > 0 && sharesByMax()) {
        let room = left + of.reduce((a, i) => a + mins[i], 0), total = of.reduce((a, i) => a + maxs[i], 0);
        for (const i of of) { cols[i] = total > 0 ? Math.max(mins[i], (room * maxs[i]) / total) : mins[i]; room -= cols[i]; total -= maxs[i]; }
        // (what the least widths took too much comes off the columns wider than theirs)
        let over = of.reduce((a, i) => a + cols[i] - mins[i], 0);
        for (const i of of.reverse()) if (room < 0 && over > 0) { const d = cols[i] - mins[i], cut = (room * d) / over; cols[i] += cut; room -= cut; over -= d; }
      } else for (const i of of) cols[i] = mins[i] + (maxs[i] - mins[i]) * r;
      left -= lack * r;
    }
  } else for (let i = 0; i < nCols; i++) cols[i] = mins[i];
  for (let i = 0; i < nCols; i++) cols[i] = lt(cols[i]);
  // (what rounding leaves goes to the last column)
  const rest = avail - cols.reduce((a, c) => a + c, 0);
  if (nCols && rest > 0 && rest < nCols / 32) cols[nCols - 1] += rest;
  const colX: number[] = [];
  let x = t.bl + t.pl + hs;
  for (let i = 0; i < nCols; i++) { colX.push(x); x += cols[i] + hs; }
  // captions on top
  let y = t.bt + t.pt;
  for (const c of captions) { layoutBox(c, { cbW: w - bp, cbH: null }); c.x = t.bl + t.pl + c.ml; c.y = y + c.mt; y += c.mt + c.h + c.mb; }
  y += vs;
  // lay out cells for heights
  const rowH = new Array(rows.length).fill(0);
  for (const c of cells) {
    const cw = colX[c.col + c.colSpan - 1] + cols[c.col + c.colSpan - 1] - colX[c.col];
    layoutBox(c.box, { cbW: cw, cbH: null, forcedW: cw });
    if (c.rowSpan === 1) rowH[c.row] = Math.max(rowH[c.row], c.box.h);
  }
  rows.forEach((r, i) => { const rh = resolveHeight(r, r.style.height, null); if (rh != null) rowH[i] = Math.max(rowH[i], rh); });
  const rowY: number[] = [];
  for (let i = 0; i < rows.length; i++) { rowY.push(y); y += rowH[i] + vs; }
  const tableContentBottom = y;
  // position rows (relative to their group) and cells
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    resolveEdges(r, w);
    const group = r.parent !== t ? r.parent! : null;
    r.w = w - bp - 2 * hs; r.h = rowH[i];
    const absX = t.bl + t.pl + hs, absY = rowY[i];
    if (group) { r.x = absX - group.x; r.y = absY - group.y; } else { r.x = absX; r.y = absY; }
  }
  // row groups span their rows
  for (const g of t.children) {
    if (g.inner !== 'row-group') continue;
    const rs = g.children.filter(r => r.inner === 'row');
    resolveEdges(g, w);
    if (!rs.length) { g.x = t.bl + t.pl; g.y = y; g.w = w - bp; g.h = 0; continue; }
    const first = rows.indexOf(rs[0]), last = rows.indexOf(rs[rs.length - 1]);
    const gy = rowY[first], gh = rowY[last] + rowH[last] - gy;
    // rows were positioned relative to g.x/g.y assumed 0: shift
    const oldX = g.x, oldY = g.y;
    g.x = t.bl + t.pl; g.y = gy; g.w = w - bp; g.h = gh;
    for (const r of rs) { r.x += oldX - g.x; r.y += oldY - g.y; }
  }
  for (const c of cells) {
    const r = rows[c.row];
    const h = rowY[c.row + c.rowSpan - 1] + rowH[c.row + c.rowSpan - 1] - rowY[c.row];
    const cw = c.box.w;
    if (Math.abs(c.box.h - h) > 0.01) {
      const contentH = c.box.h - bpH(c.box);
      const va = c.box.style.verticalAlign;
      layoutBox(c.box, { cbW: cw, cbH: null, forcedW: cw, forcedH: h });
      const free = h - bpH(c.box) - contentH;
      const dy = va === 'middle' ? lt(free / 2) : va === 'bottom' ? free : 0;
      if (dy) shiftCell(c.box, dy);
    }
    // cell coords relative to row
    const absX = colX[c.col], absY = rowY[c.row];
    const rAbs = absOf(r, t);
    c.box.x = absX - rAbs.x; c.box.y = absY - rAbs.y;
  }
  let h = resolveHeight(t, s.height, space.cbH) ?? (tableContentBottom - t.bt - t.pt) + bpH(t);
  h = Math.max(h, tableContentBottom - t.bt - t.pt + bpH(t));
  if (space.forcedH != null) h = space.forcedH;
  t.h = clampH(t, h, space.cbH);
  const firstCell = cells.find(c => c.row === 0);
  t.baseline = firstCell && firstCell.box.baseline != null ? rowY[0] + firstCell.box.baseline : null;
  t.lastBaseline = t.baseline;
}

function absOf(b: Box, t: Box) { let x = 0, y = 0; for (let n: Box | null = b; n && n !== t; n = n.parent) { x += n.x; y += n.y; } return { x, y }; }

function shiftCell(b: Box, dy: number) {
  if (b.lines) for (const l of b.lines) { l.top += dy; l.baseline += dy; for (const f of l.frags) f.baseline += dy; for (const a of l.atomics) a.y += dy; }
  else for (const c of b.children) c.y += dy;
  const walk = (x: Box) => { for (const c of x.children) { if (c.inlineFrags) for (const f of c.inlineFrags) f.y += dy; walk(c); } };
  if (b.lines) walk(b);
  if (b.baseline != null) b.baseline += dy;
}
