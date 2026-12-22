// Flexbox layout (CSS Flexible Box Layout Module Level 1, simplified where unused).

import { Box } from './box';
import { type Space, layoutBox, resolveEdges, resolveWidth, preferredWidth, resolveHeight, clampW, clampH, bpW, bpH, minContent, contentMin, maxContent, rl, lt, applyRelative } from './layout';
import type { SizeVal } from '../css/computed';
import { resolveLen } from '../css/values';

interface Item {
  box: Box;
  base: number;       // flex base size (border-box main)
  hypo: number;       // hypothetical main size (border-box)
  target: number;     // resolved main size
  frozen: boolean;
  minMain: number; maxMain: number;
  mainMargin: number; // sum of non-auto main margins
  crossMargin: number;
  cross: number;      // border-box cross size
  grow: number; shrink: number;
  autoMainStart: boolean; autoMainEnd: boolean; autoCrossStart: boolean; autoCrossEnd: boolean;
  baseline: number;
}

function gapPx(v: unknown, basis: number) { return v === 'normal' ? 0 : rl(v as Parameters<typeof rl>[0], basis); }

export function flexIntrinsic(box: Box): { min: number; max: number } {
  const s = box.style;
  const row = s.flexDirection.startsWith('row');
  const items = box.children.filter(c => !c.isPositioned);
  const gap = gapPx(s.columnGap, 0);
  let min = 0, max = 0;
  for (const c of items) {
    resolveEdges(c, 0);
    const m = c.ml + c.mr;
    const cmin = flexItemMinContribution(c) + m, cmax = flexItemMaxContribution(c) + m;
    if (row) {
      max += cmax;
      if (s.flexWrap === 'nowrap') min += cmin; else min = Math.max(min, cmin);
    } else { max = Math.max(max, cmax); min = Math.max(min, cmin); }
  }
  if (row && items.length > 1) { max += gap * (items.length - 1); if (s.flexWrap === 'nowrap') min += gap * (items.length - 1); }
  return { min, max: Math.max(min, max) };
}
function flexItemMaxContribution(c: Box) {
  const s = c.style;
  const basis = s.flexBasis;
  if (typeof basis === 'number' && s.flexGrow === 0) {
    const b = s.boxSizing === 'border-box' ? basis : basis + bpW(c);
    return Math.max(b, minContent(c));
  }
  return maxContent(c);
}
function flexItemMinContribution(c: Box) {
  const s = c.style;
  if (s.minWidth !== 'auto') return minContent(c);
  return minContent(c);
}

export function layoutFlex(box: Box, space: Space) {
  const s = box.style;
  const row = s.flexDirection.startsWith('row');
  const reverse = s.flexDirection.endsWith('reverse');
  const wrap = s.flexWrap !== 'nowrap';
  // container width
  let w: number;
  if (space.forcedW != null) w = space.forcedW;
  else {
    const sw = preferredWidth(box, space.cbW, space.cbH);
    if (sw != null) w = sw;
    else if (space.shrink || box.outer === 'inline' || box.isPositioned || s.float !== 'none' || box.el?.localName === 'button') {
      const avail = (space.availW ?? space.cbW) - box.ml - box.mr;
      w = Math.min(Math.max(minContent(box), avail), maxContent(box));
    } else w = space.cbW - box.ml - box.mr;
    w = clampW(box, w, space.cbW);
    if (box.outer === 'block' && !space.shrink && !box.isPositioned) {
      const free = space.cbW - w - box.ml - box.mr;
      if (s.marginLeft === 'auto' && s.marginRight === 'auto') { box.ml += lt(Math.max(0, free) / 2); box.mr = space.cbW - w - box.ml; }
      else if (s.marginLeft === 'auto') box.ml += Math.max(0, free);
      else if (s.marginRight === 'auto') box.mr += free;
    }
  }
  box.w = w;
  const cw = w - bpW(box);
  const specH = space.forcedH ?? resolveHeight(box, s.height, space.cbH);
  const ch: number | null = specH != null ? Math.max(0, specH - bpH(box)) : null;
  const mainSize: number | null = row ? cw : ch;
  const rowGap = gapPx(s.rowGap, ch ?? 0), colGap = gapPx(s.columnGap, cw);
  const mainGap = row ? colGap : rowGap;
  const crossGap = row ? rowGap : colGap;
  const kids = box.children.filter(c => !c.isPositioned);
  const ordered = kids.map((b, i) => ({ b, i })).sort((a, b) => a.b.style.order - b.b.style.order || a.i - b.i).map(x => x.b);
  const percentHBasis = ch;
  const items: Item[] = ordered.map(c => {
    resolveEdges(c, cw);
    const cs = c.style;
    const it: Item = {
      box: c, base: 0, hypo: 0, target: 0, frozen: false, minMain: 0, maxMain: Infinity, mainMargin: 0, crossMargin: 0, cross: 0,
      grow: cs.flexGrow, shrink: cs.flexShrink,
      autoMainStart: (row ? cs.marginLeft : cs.marginTop) === 'auto', autoMainEnd: (row ? cs.marginRight : cs.marginBottom) === 'auto',
      autoCrossStart: (row ? cs.marginTop : cs.marginLeft) === 'auto', autoCrossEnd: (row ? cs.marginBottom : cs.marginRight) === 'auto',
      baseline: 0,
    };
    it.mainMargin = row ? c.ml + c.mr : c.mt + c.mb;
    it.crossMargin = row ? c.mt + c.mb : c.ml + c.mr;
    // flex base size
    const basis = cs.flexBasis;
    let base: number | null = null;
    if (basis !== 'auto' && basis !== 'content') {
      if (typeof basis === 'number' || (typeof basis === 'object' && basis && 'px' in basis && (mainSize != null || (row && basis.pct === 0)))) {
        const px = lt(resolveLen(basis as Parameters<typeof resolveLen>[0], mainSize ?? 0));
        base = cs.boxSizing === 'border-box' ? Math.max(px, row ? bpW(c) : bpH(c)) : px + (row ? bpW(c) : bpH(c));
      } else if (basis === 'min-content' || basis === 'max-content' || basis === 'fit-content') {
        base = row ? (basis === 'min-content' ? minContent(c) : maxContent(c)) : null;
      }
    }
    // (a percentage of a height that is not known yet is the content's height)
    const content = basis === 'content' || (typeof basis === 'object' && basis && 'pct' in basis && mainSize == null && !row);
    if (base == null && !content) {
      const main = row ? preferredWidth(c, cw, ch) : resolveHeight(c, cs.height, percentHBasis);
      if (main != null) base = main;
    }
    if (base == null) {
      if (row) base = maxContent(c);
      else {
        // content height at the item's cross size
        const crossW = itemCrossSizeForMeasure(c, cw, s.alignItems);
        layoutBox(c, { cbW: cw, cbH: null, forcedW: crossW });
        base = c.h;
      }
    }
    it.base = base;
    // min/max main
    const minV = row ? cs.minWidth : cs.minHeight;
    const maxV = row ? cs.maxWidth : cs.maxHeight;
    const mx = row ? resolveWidth(c, maxV, cw) : resolveHeight(c, maxV, percentHBasis);
    it.maxMain = mx ?? Infinity;
    if (minV === 'auto') {
      // automatic minimum size
      const scroll = (row ? cs.overflowX : cs.overflowY) !== 'visible' && (row ? cs.overflowX : cs.overflowY) !== 'clip';
      if (scroll) it.minMain = row ? bpW(c) : bpH(c);
      else {
        let least: number;
        if (row) least = contentMin(c);
        else {
          const crossW = itemCrossSizeForMeasure(c, cw, s.alignItems);
          layoutBox(c, { cbW: cw, cbH: null, forcedW: crossW });
          least = c.h;
        }
        const specified = row ? preferredWidth(c, cw, ch) : resolveHeight(c, cs.height, percentHBasis);
        if (specified != null) least = Math.min(least, specified);
        if (mx != null) least = Math.min(least, mx);
        it.minMain = least;
      }
    } else it.minMain = (row ? resolveWidth(c, minV, cw) : resolveHeight(c, minV, percentHBasis)) ?? 0;
    it.hypo = Math.max(it.minMain, Math.min(it.maxMain, it.base));
    return it;
  });
  if (reverse) items.reverse();
  // ---- collect lines ----
  const lines: Item[][] = [];
  if (!wrap || mainSize == null) lines.push(items);
  else {
    let cur: Item[] = []; let used = 0;
    for (const it of items) {
      const out = it.hypo + it.mainMargin;
      if (cur.length && used + mainGap + out > mainSize + 0.001) { lines.push(cur); cur = []; used = 0; }
      used += (cur.length ? mainGap : 0) + out;
      cur.push(it);
    }
    if (cur.length || !lines.length) lines.push(cur);
  }
  // ---- resolve flexible lengths ----
  const containerMain = mainSize ?? Math.max(0, ...lines.map(l => l.reduce((a, it) => a + it.hypo + it.mainMargin, 0) + mainGap * Math.max(0, l.length - 1)));
  let finalMain = containerMain;
  if (!row && ch == null) {
    // column with indefinite height: main size = content
    finalMain = containerMain;
  }
  for (const line of lines) resolveFlexible(line, finalMain, mainGap, row);
  // ---- cross sizes ----
  const crossAvail = row ? ch : cw;
  for (const line of lines) {
    for (const it of line) {
      const c = it.box;
      const cs = c.style;
      if (row) {
        layoutBox(c, { cbW: cw, cbH: percentHBasis, forcedW: it.target });
        it.cross = c.h;
        it.baseline = c.baseline ?? c.h;
      } else {
        const crossW = itemCrossSizeForMeasure(c, cw, s.alignItems);
        layoutBox(c, { cbW: cw, cbH: percentHBasis, forcedW: crossW, forcedH: it.target });
        it.cross = c.w;
        it.baseline = c.baseline ?? c.h;
      }
      void cs;
    }
  }
  const lineCross: number[] = lines.map(line => {
    let m = 0, maxAsc = 0, maxDesc = 0;
    for (const it of line) {
      const al = alignOf(it.box, s.alignItems);
      if (al === 'baseline' && row) { const asc = it.baseline + (it.box.mt); maxAsc = Math.max(maxAsc, asc); maxDesc = Math.max(maxDesc, it.cross + it.crossMargin - asc); }
      else m = Math.max(m, it.cross + it.crossMargin);
    }
    return Math.max(m, maxAsc + maxDesc);
  });
  if (lines.length === 1 && crossAvail != null && !wrap) lineCross[0] = crossAvail;
  // container cross size
  let crossContent = lineCross.reduce((a, b) => a + b, 0) + crossGap * Math.max(0, lines.length - 1);
  let containerCross: number;
  if (row) {
    let h = specH ?? crossContent + bpH(box);
    if (space.forcedH == null) h = clampH(box, h, space.cbH);
    box.h = h;
    containerCross = h - bpH(box);
  } else {
    containerCross = cw;
  }
  if (lines.length === 1 && !wrap) lineCross[0] = containerCross;
  // align-content (stretch default for multi-line)
  let crossFree = containerCross - crossContent;
  let crossStart = 0, crossBetween = 0;
  const ac = s.alignContent;
  if (wrap && lines.length >= 1) {
    if ((ac === 'normal' || ac === 'stretch') && crossFree > 0) { const add = crossFree / lines.length; for (let i = 0; i < lineCross.length; i++) lineCross[i] += add; crossFree = 0; }
    else if (ac === 'center') crossStart = crossFree / 2;
    else if (ac === 'flex-end' || ac === 'end') crossStart = crossFree;
    else if (ac === 'space-between' && lines.length > 1) crossBetween = crossFree / (lines.length - 1);
    else if (ac === 'space-around') { crossBetween = crossFree / lines.length; crossStart = crossBetween / 2; }
    else if (ac === 'space-evenly') { crossBetween = crossFree / (lines.length + 1); crossStart = crossBetween; }
  }
  crossContent = lineCross.reduce((a, b) => a + b, 0);
  // stretch items
  lines.forEach((line, li) => {
    for (const it of line) {
      const c = it.box; const cs = c.style;
      const al = alignOf(c, s.alignItems);
      const crossAuto = row ? cs.height === 'auto' : cs.width === 'auto';
      if (al === 'stretch' && crossAuto && !it.autoCrossStart && !it.autoCrossEnd) {
        let sz = lineCross[li] - it.crossMargin;
        sz = row ? clampH(c, sz, percentHBasis) : clampW(c, sz, cw);
        if (Math.abs(sz - it.cross) > 0.001 || true) {
          if (row) layoutBox(c, { cbW: cw, cbH: sz - bpH(c), forcedW: it.target, forcedH: sz });
          else layoutBox(c, { cbW: cw, cbH: percentHBasis, forcedW: sz, forcedH: it.target });
          it.cross = sz;
          it.baseline = c.baseline ?? c.h;
        }
      }
    }
  });
  // ---- main axis positions ----
  let mainExtentMax = 0;
  let crossPos = crossStart;
  const jc = s.justifyContent;
  const contentLeft = box.bl + box.pl, contentTop = box.bt + box.pt;
  box.baseline = null;
  lines.forEach((line, li) => {
    const used = line.reduce((a, it) => a + it.target + it.mainMargin, 0) + mainGap * Math.max(0, line.length - 1);
    let free = finalMain - used;
    const autoCount = line.reduce((a, it) => a + (it.autoMainStart ? 1 : 0) + (it.autoMainEnd ? 1 : 0), 0);
    let start = 0, between = 0, autoEach = 0;
    if (autoCount && free > 0) { autoEach = free / autoCount; free = 0; }
    else {
      const j = reverse ? flipJustify(jc) : jc;
      if (j === 'center') start = free / 2;
      else if (j === 'flex-end' || j === 'end' || j === 'right') start = free;
      else if (j === 'space-between') { if (line.length > 1) between = Math.max(0, free) / (line.length - 1); else if (free < 0) start = 0; }
      else if (j === 'space-around') { between = Math.max(0, free) / line.length; start = between / 2; if (free < 0) start = free / 2; }
      else if (j === 'space-evenly') { between = Math.max(0, free) / (line.length + 1); start = between; if (free < 0) start = free / 2; }
      if (reverse && (j === 'normal' || j === 'flex-start' || j === 'start' || j === 'stretch')) start = free;
    }
    let pos = start;
    // line baseline
    let maxAsc = 0;
    for (const it of line) if (alignOf(it.box, s.alignItems) === 'baseline' && row) maxAsc = Math.max(maxAsc, it.baseline + it.box.mt);
    for (let k = 0; k < line.length; k++) {
      const it = line[k]; const c = it.box;
      if (it.autoMainStart) pos += autoEach;
      const mStart = row ? c.ml : c.mt;
      const mainPos = lt(pos + mStart);
      // cross
      const al = alignOf(c, s.alignItems);
      const lc = lineCross[li];
      let cpos: number;
      const mcs = row ? c.mt : c.ml;
      const outerCross = it.cross + it.crossMargin;
      if (it.autoCrossStart && it.autoCrossEnd) cpos = (lc - it.cross) / 2;
      else if (it.autoCrossStart) cpos = lc - it.cross - (row ? c.mb : c.mr);
      else if (it.autoCrossEnd) cpos = mcs;
      else if (al === 'center') cpos = (lc - outerCross) / 2 + mcs;
      else if (al === 'flex-end' || al === 'end' || al === 'self-end') cpos = lc - outerCross + mcs;
      else if (al === 'baseline' && row) cpos = maxAsc - it.baseline;
      else cpos = mcs;
      if (s.flexWrap === 'wrap-reverse') cpos = lc - cpos - it.cross;
      cpos = lt(crossPos + cpos);
      if (row) { c.x = contentLeft + mainPos; c.y = contentTop + cpos; }
      else { c.x = contentLeft + cpos; c.y = contentTop + mainPos; }
      if (c.style.position === 'relative') applyRelative(c, cw, ch);
      if (box.baseline == null && li === 0) {
        const bl = c.baseline != null ? c.y + c.baseline : c.y + c.h;
        if (al === 'baseline' || k === 0) box.baseline = bl;
      }
      pos += it.target + (row ? c.ml + c.mr : c.mt + c.mb) + mainGap + between;
      if (it.autoMainEnd) pos += autoEach;
    }
    mainExtentMax = Math.max(mainExtentMax, pos);
    crossPos += lineCross[li] + crossGap + crossBetween;
  });
  if (!row) {
    let h = specH ?? finalMain + bpH(box);
    if (specH == null) {
      // column container with auto height: content height
      h = containerMain + bpH(box);
    }
    if (space.forcedH == null) h = clampH(box, h, space.cbH);
    box.h = h;
    if (ch == null && Math.abs(h - bpH(box) - finalMain) > 0.01) {
      // height changed by min/max: re-resolve with new main size
      const nm = h - bpH(box);
      for (const line of lines) resolveFlexible(line, nm, mainGap, row);
      let pos = 0;
      const free = nm - lines[0].reduce((a, it) => a + it.target + it.mainMargin, 0) - mainGap * Math.max(0, lines[0].length - 1);
      const j = jc;
      if (j === 'center') pos = free / 2; else if (j === 'flex-end' || j === 'end') pos = free;
      const between = j === 'space-between' && lines[0].length > 1 ? Math.max(0, free) / (lines[0].length - 1) : 0;
      for (const it of lines[0]) {
        const c = it.box;
        layoutBox(c, { cbW: cw, cbH: null, forcedW: c.w, forcedH: it.target });
        c.y = contentTop + lt(pos + c.mt);
        pos += it.target + c.mt + c.mb + mainGap + between;
      }
    }
  }
  if (box.baseline == null && lines[0]?.[0]) { const c = lines[0][0].box; box.baseline = c.baseline != null ? c.y + c.baseline : null; }
  box.lastBaseline = box.baseline;
}

function flipJustify(j: string) {
  if (j === 'flex-start' || j === 'start' || j === 'normal') return 'flex-end';
  if (j === 'flex-end' || j === 'end') return 'flex-start';
  return j;
}

export function alignOf(c: Box, alignItems: string): string {
  let a = c.style.alignSelf;
  if (a === 'auto') a = alignItems;
  if (a === 'normal') a = c.inner === 'replaced' && false ? 'start' : 'stretch';
  if (a === 'self-start' || a === 'start') a = 'flex-start';
  if (a === 'self-end' || a === 'end') a = 'flex-end';
  if (a === 'first baseline' || a === 'last baseline') a = 'baseline';
  if (a.startsWith('safe ') || a.startsWith('unsafe ')) a = a.split(' ')[1];
  return a;
}

/** Width used when measuring a column-flex item's height before stretching. */
function itemCrossSizeForMeasure(c: Box, cw: number, alignItems: string): number {
  const cs = c.style;
  const w = preferredWidth(c, cw, null);
  if (w != null) return clampW(c, w, cw);
  const al = alignOf(c, alignItems);
  if (al === 'stretch' && cs.marginLeft !== 'auto' && cs.marginRight !== 'auto') return clampW(c, cw - c.ml - c.mr, cw);
  return clampW(c, Math.min(Math.max(minContent(c), cw - c.ml - c.mr), maxContent(c)), cw);
}

function resolveFlexible(line: Item[], main: number, gap: number, row: boolean) {
  const used = line.reduce((a, it) => a + it.hypo + it.mainMargin, 0) + gap * Math.max(0, line.length - 1);
  const growing = used < main;
  for (const it of line) {
    it.frozen = false;
    it.target = it.hypo;
    const factor = growing ? it.grow : it.shrink;
    if (factor === 0 || (growing && it.base > it.hypo) || (!growing && it.base < it.hypo)) { it.frozen = true; it.target = it.hypo; }
  }
  const initialFree = () => main - gap * Math.max(0, line.length - 1) - line.reduce((a, it) => a + it.mainMargin + (it.frozen ? it.target : it.base), 0);
  const free0 = initialFree();
  for (let iter = 0; iter < 20; iter++) {
    const unfrozen = line.filter(it => !it.frozen);
    if (!unfrozen.length) break;
    let free = initialFree();
    const sumFactors = unfrozen.reduce((a, it) => a + (growing ? it.grow : it.shrink), 0);
    if (sumFactors < 1) { const f = free0 * sumFactors; if (Math.abs(f) < Math.abs(free)) free = f; }
    if (growing) {
      for (const it of unfrozen) it.target = it.base + (sumFactors > 0 ? (free * it.grow) / sumFactors : 0);
    } else {
      // (in proportion to the size without padding and borders)
      const inner = (it: Item) => it.shrink * Math.max(0, it.base - (row ? bpW(it.box) : bpH(it.box)));
      const sumScaled = unfrozen.reduce((a, it) => a + inner(it), 0);
      for (const it of unfrozen) it.target = it.base + (sumScaled > 0 ? (free * inner(it)) / sumScaled : 0);
    }
    // clamp & freeze
    let totalViolation = 0;
    const viol = new Map<Item, number>();
    for (const it of unfrozen) {
      const c = Math.max(it.minMain, Math.min(it.maxMain, it.target));
      viol.set(it, c - it.target);
      totalViolation += c - it.target;
      it.target = c;
    }
    if (Math.abs(totalViolation) < 1e-6) { for (const it of unfrozen) it.frozen = true; break; }
    for (const it of unfrozen) {
      const v = viol.get(it)!;
      if ((totalViolation > 0 && v > 0) || (totalViolation < 0 && v < 0)) it.frozen = true;
    }
  }
  // LayoutUnit snapping (Blink distributes with LayoutUnits)
  for (const it of line) it.target = lt(Math.max(0, it.target));
}
export type { SizeVal };
