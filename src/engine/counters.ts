// CSS counters and list numbering styles.

import { CElement } from './dom';
import type { ComputedStyle } from './css/computed';
import { splitWS } from './css/values';

const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
function roman(n: number) { let s = ''; for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; } return s; }
/** 1 → a, 26 → z, 27 → aa. */
function letters(n: number, first: number, size: number): string { let s = ''; for (; n > 0; n = Math.floor((n - 1) / size)) s = String.fromCharCode(first + ((n - 1) % size)) + s; return s; }

/** A number in a counter style (those browsers share; an unknown one is decimal). */
export function formatCounter(n: number, style: string): string {
  switch (style) {
    case 'none': return '';
    case 'disc': return '•';
    case 'circle': return '◦';
    case 'square': return '▪';
    case 'disclosure-closed': return '▸';
    case 'disclosure-open': return '▾';
    case 'decimal-leading-zero': return `${n < 0 ? '-' : ''}${Math.abs(n) < 10 ? '0' : ''}${Math.abs(n)}`;
    case 'lower-alpha': case 'lower-latin': return n > 0 ? letters(n, 97, 26) : String(n);
    case 'upper-alpha': case 'upper-latin': return n > 0 ? letters(n, 65, 26) : String(n);
    case 'lower-greek': return n > 0 ? [...letters(n, 0, 24)].map(c => 'αβγδεζηθικλμνξοπρστυφχψω'[c.charCodeAt(0)]).join('') : String(n);
    case 'lower-roman': return n > 0 && n < 4000 ? roman(n) : String(n);
    case 'upper-roman': return n > 0 && n < 4000 ? roman(n).toUpperCase() : String(n);
  }
  return String(n);
}

const unescape = (s: string) => s.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_x, h: string) => String.fromCodePoint(parseInt(h, 16))).replace(/\\(.)/g, '$1');

/** The text of a `content` value; null when it generates nothing. `counter` gives the values of a counter, outermost first. */
export function contentText(c: string, el: CElement, counter: (name: string) => number[]): string | null {
  let out = '', any = false;
  const re = /"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)'|attr\(\s*([\w-]+)[^)]*\)|\b(open-quote|close-quote|no-open-quote|no-close-quote)\b|counter\(\s*([\w-]+)\s*(?:,\s*([\w-]+)\s*)?\)|counters\(\s*([\w-]+)\s*,\s*(?:"((?:[^"\\]|\\[^])*)"|'((?:[^'\\]|\\[^])*)')\s*(?:,\s*([\w-]+)\s*)?\)|\/|\b(?:none|normal)\b/g;
  for (let m = re.exec(c); m; m = re.exec(c)) {
    if (m[0] === '/') break; // (alternative text)
    if (m[0] === 'none' || m[0] === 'normal') return null;
    any = true;
    if (m[1] != null || m[2] != null) out += unescape(m[1] ?? m[2]);
    else if (m[3]) out += el.getAttribute(m[3]) ?? '';
    else if (m[4]) out += m[4] === 'open-quote' ? '“' : m[4] === 'close-quote' ? '”' : '';
    else if (m[5]) { const v = counter(m[5]); out += formatCounter(v[v.length - 1] ?? 0, m[6] ?? 'decimal'); }
    else if (m[7]) out += counter(m[7]).map(n => formatCounter(n, m![10] ?? 'decimal')).join(unescape(m[8] ?? m[9] ?? ''));
  }
  return any ? out : null;
}

interface Instance { v: number; owner: unknown }
type Generated = CElement & { _counted?: Record<string, string | null> };
const counts = (cs: ComputedStyle | null | undefined): cs is ComputedStyle => !!cs && cs.content.includes('counter');
const pairs = (v: string, d: number): [string, number][] => { const out: [string, number][] = []; for (const t of splitWS(v)) { if (/^[+-]?\d+$/.test(t)) { if (out.length) out[out.length - 1][1] = parseInt(t, 10); } else out.push([t, d]); } return out; };

/** Walk the document in order and resolve every `content` that shows a counter. Calls `changed` for those that differ from last time. */
export function countAll(root: CElement, changed: (el: CElement) => void) {
  const scopes = new Map<string, Instance[]>();
  const top = (n: string) => { const s = scopes.get(n); return s && s[s.length - 1]; };
  const reset = (n: string, v: number, owner: unknown) => {
    let s = scopes.get(n); if (!s) scopes.set(n, (s = []));
    const t = s[s.length - 1];
    if (t && t.owner === owner) t.v = v; else s.push({ v, owner });
  };
  const apply = (cs: ComputedStyle, owner: unknown) => {
    if (cs.counterReset !== 'none') for (const [n, v] of pairs(cs.counterReset, 0)) reset(n, v, owner);
    if (cs.counterIncrement !== 'none') for (const [n, v] of pairs(cs.counterIncrement, 1)) { const t = top(n); if (t) t.v += v; else reset(n, v, owner); }
    if (cs.counterSet !== 'none') for (const [n, v] of pairs(cs.counterSet, 0)) { const t = top(n); if (t) t.v = v; else reset(n, v, owner); }
  };
  const leave = (owner: unknown) => { for (const s of scopes.values()) while (s.length && s[s.length - 1].owner === owner) s.pop(); };
  const values = (n: string) => (scopes.get(n) ?? []).map(i => i.v);
  const generated = (el: Generated, which: string, cs: ComputedStyle | null | undefined) => {
    if (!cs || cs.content === 'normal' || cs.content === 'none') { if (el._counted) delete el._counted[which]; return; }
    apply(cs, el);
    if (!counts(cs)) return;
    const t = contentText(cs.content, el, values), had = el._counted?.[which];
    if (had === t) return;
    (el._counted ??= {})[which] = t;
    if (had !== undefined) changed(el);
  };
  const walk = (el: Generated) => {
    const cs = el.computed;
    if (!cs || cs.display === 'none') return;
    apply(cs, el.parentNode);
    generated(el, 'marker', el.pseudo.marker);
    generated(el, 'before', el.pseudo.before);
    for (const c of el.childNodes) if (c.nodeType === 1) walk(c as Generated);
    generated(el, 'after', el.pseudo.after);
    leave(el);
  };
  walk(root);
}
/** What the last walk made of `content` with a counter in it (undefined: not walked yet). */
export const countedText = (el: CElement, which: string) => (el as Generated)._counted?.[which];
