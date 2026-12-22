// Inline formatting context: whitespace processing, line breaking, line boxes.

import { Box, type Line, type TextFrag, type InlineFrag } from './box';
import { breakOpportunities } from './breaks';
import { fontString, metrics, measure, chromeIntAscent, lineHeightPx, applyTextTransform, graphemes, halfLeading } from './text';
import { layoutBox, lt, luCeil, rl, resolveEdges, minContent, maxContent, applyRelative, marginsInline } from './layout';
import type { ComputedStyle } from '../css/computed';
import { resolveLen } from '../css/values';
import { clearTo, edgesAt, floats, nextBottom, placeFloat } from './float';
import { isShared } from '../css/cascade';
import { textGen } from './text';
import { viewRoot } from '../host';

// ---------------- text already laid out ----------------
// The same text in the same style breaks and measures the same: its pieces are kept per style, and for a box that holds
// one text, its finished lines (per width) and intrinsic sizes. Styles are shared by the elements that have them, so
// this also serves a page opened again. Only for styles that never change (isShared), until a font loads.

type Piece = { text: string; start: number; end: number; w: number; we: number | undefined; space: boolean; brk: boolean; br: boolean };
interface Pieces { text: string; pieces: Piece[]; prevSpace: boolean }
interface Known { gen: number; pieces: Map<string, Pieces>; lines: WeakMap<ComputedStyle, Map<string, Known1>>; sizes: Map<string, { min: number; max: number }> }
interface Known1 { lines: Line[]; text: string; h: number; baseline: number | null; last: number | null }
let knownTexts = new WeakMap<ComputedStyle, Known>();
let knownCount = 0;
function known(cs: ComputedStyle): Known | null {
  if (!isShared(cs)) return null;
  let k = knownTexts.get(cs);
  if (!k || k.gen !== textGen) { k = { gen: textGen, pieces: new Map(), lines: new WeakMap(), sizes: new Map() }; knownTexts.set(cs, k); }
  return k;
}
function countKnown() { if (++knownCount > 60000) { knownCount = 0; knownTexts = new WeakMap(); } }
/** The text of a box that holds just one (and no list marker). */
function onlyText(box: Box): Box | null {
  const c = box.children;
  return c.length === 1 && c[0].inner === 'text' && !box.marker && !(box.anonymous && box.parent?.marker) ? c[0] : null;
}
const copyLines = (lines: Line[], tb: Box): Line[] => lines.map(l => ({ top: l.top, height: l.height, baseline: l.baseline, left: l.left, width: l.width, atomics: [], frags: l.frags.map(f => ({ ...f, box: tb })) }));

type Tok =
  | { k: 'text'; box: Box; style: ComputedStyle; font: string; text: string; start: number; end: number; w: number; we?: number; space: boolean; brk: boolean; parent: Box | null; ls: number; ws: number }
  | { k: 'open'; box: Box; w: number; parent: Box | null }
  | { k: 'close'; box: Box; w: number; parent: Box | null }
  | { k: 'atomic'; box: Box; w: number; parent: Box | null }
  | { k: 'br'; box: Box; w: 0; parent: Box | null }
  | { k: 'abs'; box: Box; w: 0; parent: Box | null }
  | { k: 'float'; box: Box; w: 0; parent: Box | null };

/** Line fit tolerance: Chrome compares widths in LayoutUnits (1/64 px, rounded). */
const FIT_EPS = 1 / 128;

function collapses(cs: ComputedStyle) { return cs.whiteSpaceCollapse === 'collapse' || cs.whiteSpaceCollapse === 'preserve-breaks'; }
function wraps(cs: ComputedStyle) { return cs.textWrapMode !== 'nowrap'; }

/** Process whitespace for each text box in the IFC and produce tokens. */
function tokenize(container: Box, forIntrinsic: boolean, cw: number): Tok[] {
  const toks: Tok[] = [];
  let prevSpace = true; // collapsible space state across items (start of line = true)
  const walk = (b: Box, parent: Box | null) => {
    for (const c of b.children) {
      if (c.isPositioned) { toks.push({ k: 'abs', box: c, w: 0, parent }); continue; }
      if (c.inner === 'text') { addText(c, parent); continue; }
      if (c.style.float !== 'none' && !forIntrinsic && floats) { toks.push({ k: 'float', box: c, w: 0, parent }); continue; }
      if (c.outer === 'inline' && c.inner === 'inline') {
        if (c.el?.localName === 'br') { toks.push({ k: 'br', box: c, w: 0, parent }); prevSpace = true; continue; }
        resolveEdges(c, cw);
        toks.push({ k: 'open', box: c, w: c.ml + c.bl + c.pl, parent });
        walk(c, c);
        toks.push({ k: 'close', box: c, w: c.pr + c.br + c.mr, parent });
        continue;
      }
      // atomic inline (inline-block, replaced, inline-flex...) or block inside inline (approximated as atomic)
      toks.push({ k: 'atomic', box: c, w: 0, parent });
      prevSpace = false;
    }
  };
  const addText = (tb: Box, parent: Box | null) => {
    const cs = tb.style;
    const raw = tb.text;
    const kn = known(cs), key = kn ? (prevSpace ? '1' : '0') + raw : '';
    if (kn) {
      const p = kn.pieces.get(key);
      if (p) {
        tb.text = p.text; prevSpace = p.prevSpace;
        if (!p.pieces.length) return;
        const font = fontString(cs), ls = cs.letterSpacing, ws = cs.wordSpacing;
        for (const q of p.pieces) {
          if (q.br) toks.push({ k: 'br', box: tb, w: 0, parent });
          else toks.push({ k: 'text', box: tb, style: cs, font, text: q.text, start: q.start, end: q.end, w: q.w, we: q.we, space: q.space, brk: q.brk, parent, ls, ws });
        }
        return;
      }
    }
    const first = toks.length;
    addNew(tb, cs, raw, parent);
    if (kn) {
      countKnown();
      kn.pieces.set(key, { text: tb.text, prevSpace, pieces: toks.slice(first).map(t => (t.k === 'text' ? { text: t.text, start: t.start, end: t.end, w: t.w, we: t.we, space: t.space, brk: t.brk, br: false } : { text: '', start: 0, end: 0, w: 0, we: undefined, space: false, brk: false, br: true })) });
    }
  };
  const addNew = (tb: Box, cs: ComputedStyle, raw: string, parent: Box | null) => {
    raw = applyTextTransform(raw, cs.textTransform);
    const font = fontString(cs);
    const ls = cs.letterSpacing, wsp = cs.wordSpacing;
    const collapse = collapses(cs);
    const keepBreaks = cs.whiteSpaceCollapse !== 'collapse';
    let text = '';
    if (collapse) {
      for (let i = 0; i < raw.length; i++) {
        let ch = raw[i];
        if (ch === '\n' && keepBreaks) { text += '\n'; prevSpace = true; continue; }
        if (ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f') ch = ' ';
        if (ch === ' ') { if (prevSpace) continue; prevSpace = true; text += ' '; continue; }
        prevSpace = false; text += ch;
      }
    } else {
      text = raw.replace(/\r\n?/g, '\n');
      if (text.includes('\t')) text = text.replace(/\t/g, ' '.repeat(Math.max(1, Math.round(cs.tabSize))));
      prevSpace = text.length ? text[text.length - 1] === '\n' : prevSpace;
    }
    tb.text = text; // processed text (displayed)
    if (!text) return;
    const nowrap = !wraps(cs);
    const opps = nowrap ? new Set<number>() : breakOpportunities(text, cs.wordBreak === 'break-word' ? 'normal' : cs.wordBreak);
    let i = 0;
    while (i < text.length) {
      const ch = text[i];
      if (ch === '\n') { toks.push({ k: 'br', box: tb, w: 0, parent }); i++; continue; }
      if (ch === ' ') {
        let j = i; while (j < text.length && text[j] === ' ') j++;
        if (!collapse) {
          // preserved spaces: each run is one token, breakable after (pre-wrap)
          toks.push({ k: 'text', box: tb, style: cs, font, text, start: i, end: j, w: measure(font, text.slice(i, j), ls, wsp), space: true, brk: !nowrap, parent, ls, ws: wsp });
        } else {
          toks.push({ k: 'text', box: tb, style: cs, font, text, start: i, end: j, w: kw(font, ' ', text[j], ls, wsp), space: true, brk: !nowrap, parent, ls, ws: wsp });
        }
        i = j; continue;
      }
      let j = i + 1;
      while (j < text.length && text[j] !== ' ' && text[j] !== '\n' && !opps.has(j)) j++;
      toks.push({ k: 'text', box: tb, style: cs, font, text, start: i, end: j, w: kw(font, text.slice(i, j), text[j], ls, wsp), we: text[j] === ' ' ? undefined : measure(font, text.slice(i, j), ls, wsp), space: false, brk: opps.has(j), parent, ls, ws: wsp });
      i = j;
    }
  };
  void forIntrinsic;
  walk(container, null);
  // break opportunities across text-node boundaries (line breaking works on the whole paragraph text)
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k !== 'text' || t.space || t.end !== t.text.length || t.brk || !wraps(t.style)) continue;
    let n: Tok | undefined;
    for (let q = i + 1; q < toks.length; q++) { const u = toks[q]; if (u.k === 'open' || u.k === 'close' || u.k === 'abs' || u.k === 'float') continue; n = u; break; }
    if (!n || n.k !== 'text' || n.space) continue;
    const a = t.text.slice(t.start, t.end), b = n.text.slice(n.start, n.end);
    if (breakOpportunities(a + b, t.style.wordBreak === 'break-word' ? 'normal' : t.style.wordBreak).has(a.length)) t.brk = true;
  }
  return toks;
}

/** Advance of `s` including kerning with the following character (as whole-run shaping gives). */
function kw(font: string, s: string, next: string | undefined, ls: number, ws: number) {
  if (!next || next === '\n') return measure(font, s, ls, ws);
  return measure(font, s + next, ls, ws) - measure(font, next, ls, ws);
}

function canBreakAfter(toks: Tok[], i: number): boolean {
  const t = toks[i];
  const n = toks[i + 1];
  if (!n) return true;
  if (n.k === 'close') return false; // breaks happen after trailing closes
  if (t.k === 'text') return t.brk;
  if (t.k === 'atomic') return wrapsParent(t);
  if ((t.k as string) === 'close') { // look back: break if the content before the closes allowed it
    let j = i; while (j >= 0 && toks[j].k === 'close') j--;
    if (j < 0) return false;
    const p = toks[j];
    if (p.k === 'text') return p.brk;
    if (p.k === 'atomic') return wrapsParent(p);
    return false;
  }
  if (t.k === 'open') return false;
  return false;
}
function wrapsParent(t: Tok) { const s = t.parent ? t.parent.style : t.box.parent?.style; return !s || wraps(s); }
function breakBefore(toks: Tok[], i: number): boolean {
  // a break opportunity before an atomic inline (unless preceded by an open)
  const t = toks[i];
  if (t.k !== 'atomic' || i === 0) return false;
  const p = toks[i - 1];
  if (p.k === 'open') return false;
  return wrapsParent(t);
}

/** Lays out inline content of `box`; returns content height. Sets box.lines, inline frags. */
/** `text-wrap: pretty` leaves the choice of breaks to the browser, and each has its own: a real element with the same text
 * tells where its lines start. Null for content with more than text in one font. */
function prettyStarts(toks: Tok[], width: number, indent: number): Set<number> | null {
  let first: (Tok & { k: 'text' }) | null = null, text = '';
  const words: [tok: number, at: number][] = [];
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'abs') continue;
    if (t.k === 'open' || t.k === 'close') { if (t.w) return null; continue; }
    if (t.k !== 'text' || !collapses(t.style) || !wraps(t.style) || t.w > width) return null;
    first ??= t;
    if (t.font !== first.font || t.ls !== first.ls || t.ws !== first.ws) return null;
    if (!t.space) words.push([i, text.length]);
    text += t.space ? ' ' : t.text.slice(t.start, t.end);
  }
  if (!first || text.length > 5000) return null;
  const d = document.createElement('div'), n = document.createTextNode(text), r = Document.prototype.createRange.call(document), s = d.style;
  s.cssText = 'all:initial;position:absolute;visibility:hidden;text-wrap:pretty';
  s.font = first.font; s.lineHeight = '20px'; s.width = `${width}px`; s.textIndent = `${indent}px`; s.letterSpacing = `${first.ls}px`; s.wordSpacing = `${first.ws}px`;
  d.append(n); viewRoot().append(d);
  const out = new Set<number>();
  let y = -Infinity;
  for (const [i, at] of words) {
    r.setStart(n, at); r.setEnd(n, at + 1);
    const top = r.getBoundingClientRect().top;
    if (top > y + 10) { if (y !== -Infinity) out.add(i); y = top; }
  }
  d.remove();
  return out;
}

export function layoutInline(box: Box, cw: number, definiteH: number | null): number {
  const cs = box.style;
  const only = floats?.items.length ? null : onlyText(box), kn = only && isShared(cs) ? known(only.style) : null;
  let kl: Map<string, Known1> | undefined, key = '';
  if (only && kn) {
    kl = kn.lines.get(cs);
    if (!kl) kn.lines.set(cs, (kl = new Map()));
    key = cw + '|' + box.pl + '|' + box.pt + '|' + box.bl + '|' + box.bt + '|' + only.text;
    const r = kl.get(key);
    if (r) {
      only.text = r.text; only.ifcOwner = box;
      box.lines = copyLines(r.lines, only);
      box.baseline = r.baseline; box.lastBaseline = r.last;
      return r.h;
    }
  }
  continued.clear();
  let pendingContinuations: Box[] = [];
  const toks = tokenize(box, false, cw);
  // reset inline frags
  const resetFrags = (b: Box) => { for (const c of b.children) if (c.outer === 'inline' && c.inner === 'inline') { c.inlineFrags = []; c.ifcOwner = box; resetFrags(c); } else if (c.inner === 'text') c.ifcOwner = box; };
  resetFrags(box);
  // lay out atomics first (shrink-to-fit with available width)
  for (const t of toks) {
    if (t.k === 'float') layoutBox(t.box, { cbW: cw, cbH: definiteH, shrink: true, availW: cw });
    if (t.k === 'atomic') {
      layoutBox(t.box, { cbW: cw, cbH: definiteH, shrink: true, availW: cw });
      t.w = t.box.ml + t.box.w + t.box.mr;
    }
  }
  const indent = lt(resolveLen(cs.textIndent, cw));
  const breakWord = cs.overflowWrap === 'break-word' || cs.overflowWrap === 'anywhere' || cs.wordBreak === 'break-word';
  // ---- line breaking ----
  let lines: Tok[][] = [];
  /** The width lines are broken at: narrower than the box for balanced text. */
  let bw = cw;
  let cur: Tok[] = [];
  let curW = 0;
  let lastBreak = -1;
  let hasContent = false;
  // beside floats: how far they come into each line, and where it starts (its height is guessed before it is built)
  const beside: { l: number; r: number; y: number }[] | null = floats && (floats.items.length || toks.some(t => t.k === 'float')) ? [] : null;
  const guess = beside ? lineHeightPx(cs) : 0;
  let edge = { l: 0, r: 0, y: 0 };
  const start = (y: number) => { const [l, r] = edgesAt(y, guess, cw); edge = { l, r, y }; };
  if (beside) start(0);
  const avail = () => bw - (lines.length === 0 ? indent : 0) - edge.l - edge.r;
  const finish = () => {
    lines.push(cur);
    if (beside) {
      beside.push(edge);
      let h = guess;
      for (const t of cur) if (t.k === 'atomic') h = Math.max(h, t.box.mt + t.box.h + t.box.mb); else if (t.parent && t.k === 'text') h = Math.max(h, lineHeightPx(t.style));
      start(edge.y + (cur.some(t => t.k !== 'float' && t.k !== 'abs' && !(t.k === 'text' && t.space)) ? h : 0));
    }
    cur = []; curW = 0; lastBreak = -1; hasContent = false;
  };
  const breakLines = () => {
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'br') { cur.push(t); if (beside && t.box.style.clear !== 'none') { finish(); start(Math.max(edge.y, clearTo(t.box.style.clear))); } else finish(); continue; }
    if (t.k === 'float') {
      // on this line when there is room left, else below it
      const b = t.box, fits = curW + b.ml + b.w + b.mr <= avail() + FIT_EPS;
      placeFloat(b, box, cw, !hasContent || fits ? edge.y : edge.y + guess);
      if (b.style.position === 'relative') applyRelative(b, cw, null);
      start(edge.y);
      cur.push(t);
      continue;
    }
    if (t.k === 'text' && t.space && !hasContent && collapses(t.style)) {
      // leading collapsible space at line start is removed
      if (cur.every(x => x.k === 'open' || x.k === 'abs' || x.k === 'float')) continue;
    }
    const isContent = t.k === 'atomic' || (t.k === 'text' && !t.space);
    if (beside && isContent && !hasContent) {
      // a line with no room for its first word starts below the float in its way
      while ((edge.l || edge.r) && curW + (t.k === 'text' && t.we != null ? t.we : t.w) > avail() + FIT_EPS) { const n = nextBottom(edge.y); if (n == null) break; start(n); }
    }
    if (isContent && hasContent && wraps(t.k === 'text' ? t.style : (t.parent?.style ?? cs))) {
      if (breakBefore(toks, i)) lastBreak = cur.length - 1;
      // a line ending after t is reshaped without kerning into the next character
      if (curW + (t.k === 'text' && t.we != null ? t.we : t.w) > avail() + FIT_EPS) {
        if (lastBreak >= 0) {
          const rest = cur.slice(lastBreak + 1);
          cur = cur.slice(0, lastBreak + 1);
          finish();
          // carry rest (opens etc.) onto the new line
          for (const r of rest) { cur.push(r); curW += r.w; if (r.k === 'atomic' || (r.k === 'text' && !r.space)) hasContent = true; }
          // re-evaluate break points in the carried tokens
          for (let k = 0; k < cur.length; k++) if (canBreakAfterTok(cur, k, toks)) lastBreak = k;
          if (cur.length && hasContent && curW + t.w > avail() + FIT_EPS && breakWord && t.k === 'text') {
            // fallthrough to word splitting below
          }
        }
      }
    }
    // overflow-wrap: split a word that does not fit on its own line
    if (t.k === 'text' && !t.space && breakWord && t.w > avail() - curW + 0.001 && wraps(t.style)) {
      const gs = graphemes(t.text.slice(t.start, t.end));
      let pos = t.start;
      let piece = '';
      for (const g of gs) {
        const tryW = measure(t.font, piece + g, t.ls, t.ws);
        if (curW + tryW > avail() + FIT_EPS && (piece || hasContent)) {
          if (piece) { const p = { ...t, start: pos, end: pos + piece.length, w: measure(t.font, piece, t.ls, t.ws), brk: true }; cur.push(p); pos += piece.length; }
          finish();
          piece = '';
        }
        piece += g;
      }
      if (piece) { const p = { ...t, start: pos, end: pos + piece.length, w: measure(t.font, piece, t.ls, t.ws) }; cur.push(p); curW += p.w; hasContent = true; }
      if (canBreakAfter(toks, i)) lastBreak = cur.length - 1;
      continue;
    }
    cur.push(t); curW += t.w;
    if (isContent) hasContent = true;
    if (canBreakAfter(toks, i)) lastBreak = cur.length - 1;
  }
  if (cur.length) finish();
  };
  breakLines();
  if (cs.textWrapStyle === 'balance' && !beside && lines.length > 1 && lines.length <= 6) {
    // the narrowest width that takes no more lines
    const n = lines.length;
    let lo = 0, hi = cw;
    while (hi - lo > 0.5) {
      bw = (lo + hi) / 2; lines = []; breakLines();
      if (lines.length > n || lines.some(l => l.reduce((a, t) => a + (t.k === 'text' && t.space ? 0 : t.w), 0) > bw + 0.01)) lo = bw; else hi = bw;
    }
    bw = hi; lines = []; breakLines();
  } else if (cs.textWrapStyle === 'pretty' && !beside && lines.length > 1) {
    const starts = prettyStarts(toks, cw, indent);
    if (starts) {
      lines = [];
      toks.forEach((t, i) => {
        if (starts.has(i)) finish();
        if (t.k === 'text' && t.space && !hasContent) return;
        cur.push(t); if (t.k === 'text' && !t.space) hasContent = true;
      });
      if (cur.length) finish();
    }
  }

  // ---- build line boxes ----
  const out: Line[] = [];
  let y = 0;
  const strutFont = fontString(cs);
  const strutM = metrics(strutFont);
  const strutLH = lineHeightPx(cs);
  let textAlign = cs.textAlign;
  if (cs.direction === 'rtl') textAlign = textAlign === 'start' ? 'right' : textAlign === 'end' ? 'left' : textAlign;
  for (let li = 0; li < lines.length; li++) {
    const toksL = lines[li];
    const lastLine = li === lines.length - 1 || toksL[toksL.length - 1]?.k === 'br';
    // trailing collapsible spaces hang
    let end = toksL.length;
    let trailingW = 0;
    for (let k = toksL.length - 1; k >= 0; k--) {
      const t = toksL[k];
      if (t.k === 'close' || t.k === 'abs' || t.k === 'float' || t.k === 'br') continue;
      if (t.k === 'text' && t.space && (collapses(t.style) || t.style.whiteSpaceCollapse === 'preserve')) { if (collapses(t.style) || wraps(t.style)) { trailingW += t.w; end = Math.min(end, k); continue; } }
      break;
    }
    const isTrailing = (k: number) => { const t = toksL[k]; return k >= end && t.k === 'text' && t.space; };
    const at = beside?.[li];
    if (at) y = Math.max(y, at.y);
    const lineIndent = (li === 0 ? indent : 0) + (at?.l ?? 0);
    // content width
    let contentW = 0;
    for (let k = 0; k < toksL.length; k++) if (!isTrailing(k)) contentW += toksL[k].w;
    void trailingW;
    const free = cw - lineIndent - (at?.r ?? 0) - contentW;
    let offset = 0;
    let justifyExtra = 0;
    const align = textAlign === 'start' || textAlign === '-webkit-left' || textAlign === 'left' ? 'left' : textAlign === 'end' || textAlign === 'right' || textAlign === '-webkit-right' ? 'right' : textAlign === 'center' || textAlign === '-webkit-center' ? 'center' : textAlign === 'justify' ? 'justify' : 'left';
    if (align === 'right') offset = Math.max(0, free);
    else if (align === 'center') offset = lt(Math.max(0, free) / 2);
    else if (align === 'justify' && !lastLine && free > 0) {
      let spaces = 0;
      for (let k = 0; k < end; k++) { const t = toksL[k]; if (t.k === 'text' && t.space && k > 0) spaces++; }
      if (spaces) justifyExtra = free / spaces;
    }
    // ---- horizontal placement ----
    let x = box.bl + box.pl + lineIndent + offset;
    const frags: TextFrag[] = [];
    const atomics: Box[] = [];
    const openStack: { box: Box; x: number }[] = [];
    const present = new Set<Box>();
    let lastFrag: TextFrag | null = null;
    let hasLineContent = false;
    // inline boxes left open at the end of the previous line continue here (no start border/padding)
    for (const b of pendingContinuations) { openStack.push({ box: b, x }); present.add(b); }
    // the text fragment being merged is measured once it is complete (its width as one shaped run, with the character
    // that follows it): measuring every prefix as it grew was most of the cost of laying out text
    let pendK = -1;
    const flush = () => {
      const k = pendK;
      pendK = -1;
      if (k < 0 || !lastFrag) return;
      const t = toksL[k];
      if (t.k !== 'text') return;
      const prevW = lastFrag.w;
      const s = t.text.slice(lastFrag.start, lastFrag.end);
      // shape with the following character when it continues the same font run (kerning across text nodes)
      let nextCh = '';
      for (let q = k + 1; q < toksL.length; q++) {
        const u = toksL[q];
        if (u.k === 'open' || u.k === 'close') continue;
        if (u.k === 'text' && u.font === t.font && u.ls === t.ls && u.ws === t.ws) nextCh = u.text[u.start] ?? '';
        break;
      }
      let nw = nextCh ? measure(t.font, s + nextCh, t.ls, t.ws) - measure(t.font, nextCh, t.ls, t.ws) : measure(t.font, s, t.ls, t.ws);
      if (justifyExtra) { const sp = (s.match(/ /g) || []).length; nw += sp * justifyExtra; (lastFrag as TextFrag & { justify?: number }).justify = justifyExtra; }
      lastFrag.w = nw;
      // Chrome snaps each text fragment's advance up to LayoutUnit (1/64 px)
      x += (justifyExtra ? nw - prevW : luCeil(nw) - luCeil(prevW));
    };
    for (let k = 0; k < toksL.length; k++) {
      const t = toksL[k];
      if (pendK >= 0 && !(t.k === 'text' && !isTrailing(k) && lastFrag && lastFrag.box === t.box && lastFrag.end === t.start)) flush();
      if (t.parent) present.add(t.parent);
      if (t.k === 'open') { x += t.box.ml; openStack.push({ box: t.box, x }); x += t.box.bl + t.box.pl; present.add(t.box); lastFrag = null; if (t.box.bl + t.box.pl + t.box.ml > 0 || t.box.br + t.box.pr > 0) hasLineContent = true; continue; }
      if (t.k === 'close') {
        x += t.box.pr + t.box.br;
        const os = openStackPop(openStack, t.box);
        pushInlineFrag(t.box, os?.x ?? x, x, true, os != null);
        x += t.box.mr; lastFrag = null; continue;
      }
      if (t.k === 'abs') { t.box.staticParent = box; t.box.staticAX = t.box.staticAY = -1; t.box.staticX = x; t.box.staticY = y; t.box.staticInline = true; continue; }
      if (t.k === 'br') { hasLineContent = true; continue; }
      if (t.k === 'float') continue;
      if (t.k === 'atomic') {
        const b = t.box;
        b.x = x + b.ml;
        atomics.push(b);
        x += t.w; lastFrag = null; hasLineContent = true; continue;
      }
      if (isTrailing(k)) continue;
      // text: merge contiguous pieces of the same text box
      hasLineContent = true;
      if (lastFrag && lastFrag.box === t.box && lastFrag.end === t.start) {
        lastFrag.end = t.end;
      } else {
        lastFrag = { kind: 'text', box: t.box, text: t.text, start: t.start, end: t.end, x, w: 0, baseline: 0, font: t.font, style: t.style };
        frags.push(lastFrag);
      }
      pendK = k;
    }
    flush();
    // unclosed inline boxes continue on next line
    for (const os of openStack) pushInlineFrag(os.box, os.x, x, false, true);
    // reopen them on next line: mark
    pendingContinuations = openStack.map(o => o.box);
    // ---- vertical metrics ----
    if (!hasLineContent && frags.length === 0 && atomics.length === 0) {
      // empty line: zero height
      fixInlineFragsY(li, y, 0, 0, new Map());
      out.push({ top: box.bt + box.pt + y, height: 0, baseline: box.bt + box.pt + y, frags, left: box.bl + box.pl, width: 0, atomics });
      continue;
    }
    const shifts = new Map<Box | null, number>(); // baseline offset (down positive) of inline boxes relative to root baseline
    let top = -(strutM.ascent + halfLeading(strutLH, strutM));
    let bottom = strutLH + top;
    const boxMetrics = (b: Box | null): { a: number; d: number; lh: number; asc: number; desc: number } => {
      const st = b ? b.style : cs;
      const m = metrics(fontString(st));
      const lh = lineHeightPx(st);
      const asc = m.ascent + halfLeading(lh, m);
      return { a: m.ascent, d: m.descent, lh, asc, desc: lh - asc };
    };
    const shiftOf = (b: Box | null): number => {
      if (!b) return 0;
      if (shifts.has(b)) return shifts.get(b)!;
      const parentInline = b.parent && b.parent !== box && b.parent.outer === 'inline' && b.parent.inner === 'inline' ? b.parent : null;
      const ps = shiftOf(parentInline);
      const pst = parentInline ? parentInline.style : cs;
      const va = b.style.verticalAlign;
      let sh = ps;
      if (va === 'sub') sh += lt(pst.fontSize / 5 + 1);
      else if (va === 'super') sh -= lt(pst.fontSize / 3 + 1);
      else if (typeof va !== 'string') sh -= rl(va, lineHeightPx(b.style));
      else if (va === 'middle') {
        const pm = metrics(fontString(pst));
        const own = boxMetrics(b);
        sh += -(pm.xHeight / 2) + (own.asc - own.lh / 2);
      } else if (va === 'text-top') { const pm = metrics(fontString(pst)); const own = boxMetrics(b); sh += -pm.ascent + own.asc; }
      else if (va === 'text-bottom') { const pm = metrics(fontString(pst)); const own = boxMetrics(b); sh += pm.descent - own.desc; }
      shifts.set(b, sh);
      return sh;
    };
    const topBottom: { b: Box; asc: number; desc: number; atomic: boolean; va: string }[] = [];
    for (const b of present) {
      if (!b) continue;
      const va = b.style.verticalAlign;
      const m = boxMetrics(b);
      if (va === 'top' || va === 'bottom') { topBottom.push({ b, asc: m.asc, desc: m.desc, atomic: false, va }); continue; }
      const sh = shiftOf(b);
      top = Math.min(top, sh - m.asc);
      bottom = Math.max(bottom, sh + m.desc);
    }
    for (const a of atomics) {
      const va = a.style.verticalAlign;
      const asc = a.mt + (a.baseline != null && !(a.isScroller && a.inner === 'flow-root') && a.el?.localName !== 'textarea' ? a.baseline : a.h + a.mb);
      const desc = a.mt + a.h + a.mb - asc;
      const parent = a.parent && a.parent !== box && a.parent.outer === 'inline' && a.parent.inner === 'inline' ? a.parent : null;
      if (va === 'top' || va === 'bottom') { topBottom.push({ b: a, asc, desc, atomic: true, va }); continue; }
      let sh = shiftOf(parent);
      const pst = parent ? parent.style : cs;
      if (va === 'middle') { const pm = metrics(fontString(pst)); sh += -(pm.xHeight / 2) + (asc - (asc + desc) / 2); }
      else if (va === 'sub') sh += lt(pst.fontSize / 5 + 1);
      else if (va === 'super') sh -= lt(pst.fontSize / 3 + 1);
      else if (va === 'text-top') { const pm = metrics(fontString(pst)); sh += -pm.ascent + asc; }
      else if (va === 'text-bottom') { const pm = metrics(fontString(pst)); sh += pm.descent - desc; }
      else if (typeof va !== 'string') sh -= rl(va, lineHeightPx(a.style));
      shifts.set(a, sh);
      top = Math.min(top, sh - asc);
      bottom = Math.max(bottom, sh + desc);
    }
    let lineH = bottom - top;
    for (const tb of topBottom) lineH = Math.max(lineH, tb.asc + tb.desc);
    let baselineFromTop = -top;
    // bottom-aligned items may push baseline? keep simple: line grows downward
    const lineTop = box.bt + box.pt + y;
    const baseline = lineTop + baselineFromTop;
    for (const f of frags) {
      const parent = f.box.parent && f.box.parent !== box && f.box.parent.outer === 'inline' && f.box.parent.inner === 'inline' ? f.box.parent : (f.box.pseudo ? (f.box.parent !== box ? f.box.parent : null) : null);
      f.baseline = baseline + (parent ? shiftOf(parent) : 0);
    }
    for (const a of atomics) {
      const tbi = topBottom.find(t => t.b === a);
      if (tbi) a.y = tbi.va === 'top' ? lineTop + a.mt : lineTop + lineH - tbi.desc - tbi.asc + a.mt;
      else {
        const asc = a.mt + (a.baseline != null && !(a.isScroller && a.inner === 'flow-root') && a.el?.localName !== 'textarea' ? a.baseline : a.h + a.mb);
        a.y = baseline + (shifts.get(a) ?? 0) - asc + a.mt;
      }
      if (a.style.position === 'relative') applyRelative(a, cw, null);
    }
    fixInlineFragsY(li, lineTop, baseline, lineH, shifts, boxMetrics, topBottom);
    out.push({ top: lineTop, height: lineH, baseline, frags, left: box.bl + box.pl + lineIndent + offset, width: contentW, atomics });
    y += lineH;
    void baselineFromTop;
  }
  box.lines = out;
  // ellipsis
  if (cs.textOverflow === 'ellipsis' && (cs.overflowX !== 'visible') && out.length) {
    for (const l of out) applyEllipsis(l, box.bl + box.pl + cw);
  }
  if (cs.lineClamp != null && out.length > cs.lineClamp) {
    const l = out[cs.lineClamp - 1];
    applyEllipsis(l, box.bl + box.pl + cw, true);
  }
  // baselines
  const firstReal = out.find(l => l.height > 0);
  box.baseline = firstReal ? firstReal.baseline : null;
  const lastReal = [...out].reverse().find(l => l.height > 0);
  box.lastBaseline = lastReal ? lastReal.baseline : null;
  // list marker
  if (box.marker) placeMarker(box, firstReal ?? null);
  else if (box.parent && box.anonymous && box.parent.marker && box.parent.children[0] === box) placeMarker(box.parent, firstReal ?? null, box);
  if (kl && only) { countKnown(); kl.set(key, { lines: copyLines(out, null as unknown as Box), text: only.text, h: y, baseline: box.baseline, last: box.lastBaseline }); }
  return y;

  function pushInlineFrag(b: Box, x0: number, x1: number, isLast: boolean, isFirst: boolean) {
    b.inlineFrags ||= [];
    const wasContinued = continued.has(b);
    b.inlineFrags.push({ box: b, x: x0, y: 0, w: x1 - x0, h: 0, first: isFirst && !wasContinued, last: isLast });
    (b.inlineFrags[b.inlineFrags.length - 1] as InlineFrag & { line: number }).line = out.length;
    if (!isLast) continued.add(b);
  }
}

const continued = new Set<Box>();

function openStackPop(stack: { box: Box; x: number }[], b: Box) {
  for (let i = stack.length - 1; i >= 0; i--) if (stack[i].box === b) { const [o] = stack.splice(i, 1); return o; }
  return null;
}
function canBreakAfterTok(cur: Tok[], k: number, all: Tok[]): boolean {
  const idx = all.indexOf(cur[k]);
  return idx >= 0 ? canBreakAfter(all, idx) : false;
}

function fixInlineFragsY(lineIdx: number, lineTop: number, baseline: number, lineH: number, shifts: Map<Box | null, number>,
  boxMetrics?: (b: Box | null) => { a: number; d: number }, topBottom?: { b: Box; asc: number; desc: number; va: string }[]) {
  void lineIdx; void lineH; void topBottom;
  // inline frags pushed during this line have line index == current out.length; fix their vertical extents
  for (const [b] of shifts) {
    if (!b || !b.inlineFrags) continue;
    for (const f of b.inlineFrags) {
      if ((f as InlineFrag & { line: number; done?: boolean }).done) continue;
      const m = boxMetrics ? boxMetrics(b) : { a: 0, d: 0 };
      const bl = baseline + (shifts.get(b) ?? 0);
      f.y = bl - m.a - b.pt - b.bt;
      f.h = m.a + m.d + b.pt + b.pb + b.bt + b.bb;
      (f as InlineFrag & { done?: boolean }).done = true;
    }
  }
  void lineTop;
}

function applyEllipsis(l: Line, right: number, force = false) {
  const last = l.frags[l.frags.length - 1];
  const overflow = l.frags.some(f => f.x + f.w > right + 0.01);
  if (!overflow && !force) return;
  const ell = '…';
  for (let i = 0; i < l.frags.length; i++) {
    const f = l.frags[i];
    const ew = measure(f.font, ell, f.style.letterSpacing);
    if (f.x + f.w + (force && f === last ? ew : 0) <= right + 0.01 && !(force && f === last)) continue;
    // cut this fragment
    const s = f.text.slice(f.start, f.end);
    const gs = graphemes(s);
    let keep = '';
    for (const g of gs) {
      if (f.x + measure(f.font, keep + g, f.style.letterSpacing) + ew > right + 0.01) break;
      keep += g;
    }
    keep = keep.replace(/\s+$/, '');
    f.end = f.start + keep.length;
    f.w = measure(f.font, keep, f.style.letterSpacing);
    f.hasEllipsis = true;
    l.frags.length = i + 1;
    return;
  }
}

function placeMarker(li: Box, line: Line | null, anon?: Box) {
  const m = li.marker!;
  const font = fontString(m.style);
  const w = measure(font, m.text, m.style.letterSpacing);
  m.w = luCeil(w); m.h = lineHeightPx(m.style);
  // coordinates are relative to `anchor` (the anonymous block holding the first line, positioned later), else the li
  (m as Box & { anchor?: Box | null }).anchor = anon ?? null;
  const offY = 0;
  if (anon) m.x = anon.bl + anon.pl - m.w;
  else m.x = li.bl + li.pl - m.w;
  const mm = metrics(font);
  m.baseline = line ? offY + line.baseline - 0 : li.bt + li.pt + mm.ascent + Math.floor((m.h - mm.ascent - mm.descent) / 2);
  m.y = m.baseline - mm.ascent;
  // disc/circle/square are painted as shapes sized from the font ascent (Chrome's ListMarker symbol metrics)
  const t = li.style.listStyleType;
  if (t === 'disc' || t === 'circle' || t === 'square') {
    const asc = chromeIntAscent(font);
    const offset = Math.trunc((asc * 2) / 3);
    m.x += m.w - (offset + 8); // margin-start = -(offset + padding 7 + 1)
    const bw = Math.trunc((offset + 1) / 2);
    (m as Box & { symbol?: { kind: string; x: number; y: number; s: number } }).symbol = { kind: t, x: m.x + 1, y: m.y + Math.trunc((3 * (asc - offset)) / 2), s: bw };
  } else (m as Box & { symbol?: unknown }).symbol = undefined;
}

// ---------------- intrinsic sizes ----------------

export function inlineIntrinsic(box: Box): { min: number; max: number } {
  const only = onlyText(box), kn = only && isShared(box.style) && only.style === box.style ? known(only.style) : null;
  if (!kn) return measureInline(box);
  const key = only!.text;
  let r = kn.sizes.get(key);
  if (!r) { r = measureInline(box); countKnown(); kn.sizes.set(key, r); }
  return r;
}
function measureInline(box: Box): { min: number; max: number } {
  const cs = box.style;
  const toks = tokenize(box, true, 0);
  // trailing collapsible spaces are not part of max-content
  const trailing = new Set<number>();
  for (let i = toks.length - 1; i >= 0; i--) { const t = toks[i]; if (t.k === 'close' || t.k === 'abs' || t.k === 'float') continue; if (t.k === 'text' && t.space && collapses(t.style)) { trailing.add(i); continue; } break; }
  let max = 0, cur = 0, min = 0, word = 0;
  // each text item's advance is snapped up to LayoutUnit, as in line layout
  let seg = 0; let segBox: Box | null = null;
  const flush = () => { cur += luCeil(seg); seg = 0; segBox = null; };
  const indent = typeof cs.textIndent === 'number' ? cs.textIndent : 0;
  let first = true;
  const anywhere = cs.overflowWrap === 'anywhere' || cs.wordBreak === 'break-all';
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'br') { flush(); max = Math.max(max, cur + (first ? indent : 0)); cur = 0; first = false; min = Math.max(min, word); word = 0; continue; }
    if (t.k === 'abs' || t.k === 'float') continue;
    let w = t.w;
    let wmin = w;
    if (t.k === 'atomic') { const mx = maxContent(t.box), mn = minContent(t.box), m = marginsInline(t.box); w = mx + m; wmin = mn + m; }
    if (t.k === 'text' && anywhere && !t.space) wmin = Math.max(...graphemes(t.text.slice(t.start, t.end)).map(g => measure(t.font, g, t.ls)));
    if (!trailing.has(i)) {
      if (t.k === 'text') { if (segBox !== t.box) { flush(); segBox = t.box; } seg += w; }
      else { flush(); cur += w; }
    }
    if (t.k === 'text' && t.space && collapses(t.style)) {
      // (no line may break at a space in text that does not wrap)
      if (wraps(t.style)) { min = Math.max(min, word); word = 0; } else if (!trailing.has(i)) word += w;
      continue;
    }
    word += t.k === 'atomic' ? wmin : t.k === 'text' ? (anywhere ? wmin : (t.we ?? w)) : w;
    if (t.k === 'atomic' || canBreakAfter(toks, i) || anywhere) { min = Math.max(min, word); word = 0; }
  }
  flush();
  max = Math.max(max, cur + (first ? indent : 0));
  min = Math.max(min, word);
  if (!wraps(cs)) min = max;
  return { min: luCeil(min), max: luCeil(max) };
}
