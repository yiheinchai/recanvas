// Container queries: `@container` conditions, tested against the size an ancestor had when it was last laid out.

import type { CElement } from '../dom';
import { parseLen, rootEm } from './values';

export interface ContainerQuery { name: string | null; test: string }

type Size = { w: number; h: number };

/** Does `cond` hold for a container of this size? (`null`: it asks for something not known here.) */
export function evalCondition(cond: string, size: Size, type: string, el: CElement): boolean {
  const s = cond.trim();
  // not / and / or at the top level
  const parts = splitWords(s);
  if (parts[0]?.toLowerCase() === 'not') return !evalCondition(parts.slice(1).join(' '), size, type, el);
  const ops = parts.filter((_, i) => i % 2 === 1).map(o => o.toLowerCase());
  if (parts.length > 2 && ops.every(o => o === 'and')) return parts.every((p, i) => i % 2 === 1 || evalCondition(p, size, type, el));
  if (parts.length > 2 && ops.every(o => o === 'or')) return parts.some((p, i) => i % 2 === 0 && evalCondition(p, size, type, el));
  const st = /^style\((.*)\)$/is.exec(s);
  if (st) {
    const [name, ...v] = st[1].split(':'), have = el.computed?.vars.get(name.trim());
    return v.length ? have?.trim() === v.join(':').trim() : have != null;
  }
  if (!/^\(.*\)$/s.test(s)) return false;
  const inner = s.slice(1, -1).trim();
  if (inner.startsWith('(') || /^(not|style)\b/i.test(inner)) return evalCondition(inner, size, type, el);
  return feature(inner, size, type, el);
}

/** Split at spaces outside brackets. */
function splitWords(s: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (!depth && /\s/.test(c)) { if (cur) out.push(cur); cur = ''; } else cur += c;
  }
  if (cur) out.push(cur);
  return out;
}

function feature(f: string, size: Size, type: string, el: CElement): boolean {
  const value = (name: string): number | null => {
    switch (name) {
      case 'width': case 'inline-size': return size.w;
      case 'height': case 'block-size': return type === 'size' ? size.h : null;
      case 'aspect-ratio': return type === 'size' && size.h ? size.w / size.h : null;
    }
    return null;
  };
  const amount = (v: string): number => {
    const r = /^\s*([\d.]+)\s*\/\s*([\d.]+)\s*$/.exec(v);
    if (r) return Number(r[1]) / Number(r[2]);
    const l = parseLen(v.trim(), { fontSize: el.computed?.fontSize ?? 16, rootFontSize: rootEm.px, vw: innerWidth, vh: innerHeight }, true);
    return typeof l === 'number' ? l : NaN;
  };
  const range = /^(?:([^<>=]+?)\s*(<=|>=|<|>|=)\s*)?([a-z-]+)(?:\s*(<=|>=|<|>|=)\s*([^<>=]+))?$/i.exec(f);
  const cmp = (a: number, op: string, b: number) => (op === '<' ? a < b : op === '>' ? a > b : op === '<=' ? a <= b : op === '>=' ? a >= b : Math.abs(a - b) < 0.01);
  const colon = f.indexOf(':');
  if (colon < 0 && range) {
    // (`400px < width` or `width > 400px`: the name may be on either side)
    let [, before, op1, name, op2, after] = range;
    let v = value(name.toLowerCase());
    if (v == null && before && !after) { v = value(before.trim().toLowerCase()); if (v == null) return false; return cmp(v, op1, amount(name)); }
    if (name.toLowerCase() === 'orientation') return type === 'size';
    if (v == null) return false;
    if (!before && !after) return v > 0;
    return (!before || cmp(amount(before), op1, v)) && (!after || cmp(v, op2, amount(after)));
  }
  if (colon < 0) return false;
  const name = f.slice(0, colon).trim().toLowerCase(), v = f.slice(colon + 1).trim();
  if (name === 'orientation') return type === 'size' && (v === 'portrait') === (size.h >= size.w);
  const m = /^(min-|max-)?(.*)$/.exec(name)!, have = value(m[2]), want = amount(v);
  if (have == null || Number.isNaN(want)) return false;
  return m[1] === 'min-' ? have >= want : m[1] === 'max-' ? have <= want : Math.abs(have - want) < 0.01;
}

/** The size the queries see: an element's content box as last laid out. */
export const containerSize = new WeakMap<CElement, Size>();

const sizeQuery = (q: string) => /width|height|size|ratio|orientation/i.test(q.replace(/style\([^)]*\)/gi, ''));
/** Is `q` true for the nearest container of `el` it can be asked of? */
export function matchesContainer(el: CElement | null, q: ContainerQuery): boolean {
  const size = sizeQuery(q.test), tall = /height|block-size|ratio|orientation/i.test(q.test);
  for (let p = el; p; p = p.parentNode as CElement | null) {
    const cs = p.computed;
    if (!cs) continue;
    const type = cs.containerType;
    if (q.name && !cs.containerName.split(/\s+/).includes(q.name)) continue;
    if (size && (tall ? type !== 'size' : type !== 'size' && type !== 'inline-size')) continue;
    if (!size) return evalCondition(q.test, { w: 0, h: 0 }, type, p);
    const s = containerSize.get(p);
    return !!s && evalCondition(q.test, s, type, p);
  }
  return false;
}
