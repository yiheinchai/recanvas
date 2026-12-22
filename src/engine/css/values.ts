// CSS value helpers: var() substitution, calc() evaluation, lengths, splitting.

import type { ComputedStyle } from './computed';
/** What `rem` is worth now, for values parsed after the cascade (set by it). */
export const rootEm = { px: 16 };

export interface LenCtx {
  fontSize: number;
  rootFontSize: number;
  vw: number;
  vh: number;
  lineHeight?: number;
  /** The style whose font `ch` and `ex` are measured in. */
  style?: ComputedStyle;
}

/** A length that may depend on a percentage basis: px + pct% of basis, or a deferred function. */
/** Has any length been given in units of the window's size? Then a new size changes styles. */
export const viewportUnits = { used: false };

/** The viewport's sizes in px (see engine/viewport.ts, which measures them; `key` changes with any of them). */
export const viewport = {
  /** The initial containing block: what `html { height: 100% }` is. */
  w: 0, h: 0,
  /** What `position: fixed` boxes are placed in. */
  fixedW: 0, fixedH: 0,
  /** 100 of each viewport unit. */
  units: {} as Record<string, number>,
  env: null as ((name: string) => number | null) | null,
  key: '',
};
const vu = (unit: string, ctx: LenCtx) => { viewportUnits.used = true; return viewport.units[unit] ?? (unit.endsWith('w') ? ctx.vw : ctx.vh); };
/** `ch` and `ex` are the font's own sizes: how to measure them (set by the text module), and whether any style uses them. */
export const fontUnits: { used: boolean; of: ((s: ComputedStyle, unit: 'ch' | 'ex') => number) | null } = { used: false, of: null };

export type Len = number | { px: number; pct: number } | { fn: (basis: number) => number };
export const AUTO = 'auto' as const;
export type LenAuto = Len | 'auto';

export function resolveLen(l: Len, basis: number): number {
  if (typeof l === 'number') return l;
  if ('fn' in l) return l.fn(basis);
  return l.px + (l.pct * basis) / 100;
}
export function hasPct(l: Len | 'auto' | 'none' | string): boolean {
  return typeof l === 'object' && l !== null && ('fn' in l || l.pct !== 0);
}

// ---------------- splitting ----------------

/** Split a value on top-level whitespace (respecting parens/quotes). */
export function splitWS(v: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', q = '';
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q) { cur += c; if (c === '\\') { cur += v[++i] ?? ''; } else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && /\s/.test(c)) { if (cur) out.push(cur); cur = ''; continue; }
    cur += c;
  }
  if (cur) out.push(cur);
  return out;
}
export function splitComma(v: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '', q = '';
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if (q) { cur += c; if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") { q = c; cur += c; continue; }
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && c === ',') { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
export function splitSlash(v: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = '';
  for (const c of v) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (depth === 0 && c === '/') { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

// ---------------- var() ----------------

export type VarLookup = (name: string) => string | undefined;

/** Substitute var() references. Returns null when invalid at computed-value time. */
export function substituteVars(v: string, lookup: VarLookup, depth = 0): string | null {
  if (v.indexOf('var(') < 0) return v;
  if (depth > 30) return null;
  let out = '';
  let i = 0;
  while (i < v.length) {
    const j = v.indexOf('var(', i);
    if (j < 0) { out += v.slice(i); break; }
    // ensure not part of an identifier like "--foo-var("
    out += v.slice(i, j);
    let k = j + 4, d = 1;
    while (k < v.length && d) { if (v[k] === '(') d++; else if (v[k] === ')') d--; k++; }
    const inner = v.slice(j + 4, k - 1);
    const comma = topComma(inner);
    const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
    const fallback = comma < 0 ? undefined : inner.slice(comma + 1).trim();
    let val = lookup(name);
    if (val === undefined || val === 'initial' || val === '') {
      if (fallback === undefined) {
        if (val === '') { i = k; continue; } // empty custom property is valid (guaranteed-invalid aside)
        return null;
      }
      const fb = substituteVars(fallback, lookup, depth + 1);
      if (fb == null) return null;
      out += fb;
    } else {
      const sv = substituteVars(val, lookup, depth + 1);
      if (sv == null) {
        if (fallback === undefined) return null;
        const fb = substituteVars(fallback, lookup, depth + 1);
        if (fb == null) return null;
        out += fb;
      } else out += sv;
    }
    i = k;
  }
  return out;
}
function topComma(s: string) {
  let d = 0;
  for (let i = 0; i < s.length; i++) { const c = s[i]; if (c === '(') d++; else if (c === ')') d--; else if (c === ',' && d === 0) return i; }
  return -1;
}

// ---------------- env() ----------------
export function substituteEnv(v: string): string {
  if (v.indexOf('env(') < 0) return v;
  return v.replace(/env\(\s*([\w-]+)\s*(?:,\s*([^()]*(?:\([^()]*\))?[^()]*))?\)/g, (_m, name: string, fb?: string) => {
    viewportUnits.used = true;
    const px = viewport.env?.(name);
    return px != null ? `${px}px` : fb ? fb.trim() : '0px';
  });
}

// ---------------- numbers & lengths ----------------

const UNIT_RE = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)$/i;

export function unitToPx(n: number, unit: string, ctx: LenCtx): number | null {
  switch (unit) {
    case 'px': return n;
    case '': return n === 0 ? 0 : null;
    case 'rem': return n * ctx.rootFontSize;
    case 'em': return n * ctx.fontSize;
    case 'vw': case 'svw': case 'lvw': case 'dvw': return (n * vu(unit, ctx)) / 100;
    case 'vh': case 'svh': case 'lvh': case 'dvh': return (n * vu(unit, ctx)) / 100;
    case 'vmin': return (n * Math.min(vu('vw', ctx), vu('vh', ctx))) / 100;
    case 'vmax': return (n * Math.max(vu('vw', ctx), vu('vh', ctx))) / 100;
    case 'pt': return (n * 4) / 3;
    case 'pc': return n * 16;
    case 'in': return n * 96;
    case 'cm': return (n * 96) / 2.54;
    case 'mm': return (n * 96) / 25.4;
    case 'q': return (n * 96) / 101.6;
    case 'ch': case 'ex': fontUnits.used = true; return n * (ctx.style && fontUnits.of ? fontUnits.of(ctx.style, unit) : ctx.fontSize * 0.5);
    case 'lh': return n * (ctx.lineHeight ?? ctx.fontSize * 1.5);
    case 'rlh': return n * ctx.rootFontSize * 1.5;
    case 'cqw': case 'cqi': return (n * vu('svw', ctx)) / 100;
    case 'cqh': case 'cqb': return (n * vu('svh', ctx)) / 100;
  }
  return null;
}

/** Parse a length-percentage (including calc/min/max/clamp). Returns null if invalid. */
export function parseLen(v: string, ctx: LenCtx, allowUnitless = false): Len | null {
  v = v.trim();
  const m = UNIT_RE.exec(v);
  if (m) {
    const n = parseFloat(m[1]);
    const u = m[2].toLowerCase();
    if (u === '%') return { px: 0, pct: n };
    if (u === '' && allowUnitless) return n;
    return unitToPx(n, u, ctx);
  }
  if (/^(calc|min|max|clamp|-webkit-calc)\(/i.test(v)) {
    const r = evalMath(v, ctx);
    if (r == null) return null;
    if (r.kind === 'num') return allowUnitless || r.v === 0 ? r.v : null;
    if (r.kind === 'len') return r.pct === 0 ? r.px : { px: r.px, pct: r.pct };
    return r.kind === 'fn' && r.fn ? { fn: r.fn } : null;
  }
  return null;
}

export function parseNumber(v: string, ctx?: LenCtx): number | null {
  v = v.trim();
  if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(v)) return parseFloat(v);
  if (/^(calc|min|max|clamp)\(/i.test(v)) {
    const r = evalMath(v, ctx ?? { fontSize: 16, rootFontSize: 16, vw: 0, vh: 0 });
    if (r && r.kind === 'num') return r.v;
  }
  return null;
}

// ---------------- calc() evaluator ----------------

type MathVal = { kind: 'num'; v: number } | { kind: 'len'; px: number; pct: number } | { kind: 'fn'; fn: ((b: number) => number) | null } | { kind: 'deg'; v: number };

function toFn(a: MathVal): ((b: number) => number) | null {
  if (a.kind === 'num') return () => a.v;
  if (a.kind === 'len') return (b) => a.px + (a.pct * b) / 100;
  if (a.kind === 'fn') return a.fn;
  return () => a.v;
}

export function evalMath(src: string, ctx: LenCtx): MathVal | null {
  const toks = tokenizeMath(src);
  if (!toks) return null;
  let p = 0;
  const peek = () => toks[p];
  const expr = (): MathVal | null => {
    let a = term(); if (!a) return null;
    while (peek() === '+' || peek() === '-') {
      const op = toks[p++];
      const b = term(); if (!b) return null;
      a = addSub(a, b, op === '+' ? 1 : -1);
      if (!a) return null;
    }
    return a;
  };
  const term = (): MathVal | null => {
    let a = factor(); if (!a) return null;
    while (peek() === '*' || peek() === '/') {
      const op = toks[p++];
      const b = factor(); if (!b) return null;
      a = mulDiv(a, b, op as '*' | '/');
      if (!a) return null;
    }
    return a;
  };
  const factor = (): MathVal | null => {
    const t = toks[p++];
    if (t === undefined) return null;
    if (t === '(') { const v = expr(); if (toks[p++] !== ')') return null; return v; }
    if (t === '-') { const v = factor(); return v ? mulDiv(v, { kind: 'num', v: -1 }, '*') : null; }
    if (t === '+') return factor();
    const fm = /^([a-z-]+)\($/i.exec(t);
    if (fm) {
      const fn = fm[1].toLowerCase();
      const args: MathVal[] = [];
      for (;;) {
        const a = expr(); if (!a) return null;
        args.push(a);
        const n = toks[p++];
        if (n === ',') continue;
        if (n === ')') break;
        return null;
      }
      return applyFn(fn, args);
    }
    const m = UNIT_RE.exec(t);
    if (m) {
      const n = parseFloat(m[1]); const u = m[2].toLowerCase();
      if (u === '') return { kind: 'num', v: n };
      if (u === '%') return { kind: 'len', px: 0, pct: n };
      if (u === 'deg') return { kind: 'deg', v: n };
      if (u === 'rad') return { kind: 'deg', v: (n * 180) / Math.PI };
      if (u === 'turn') return { kind: 'deg', v: n * 360 };
      if (u === 'ms') return { kind: 'num', v: n / 1000 };
      if (u === 's') return { kind: 'num', v: n };
      const px = unitToPx(n, u, ctx);
      if (px == null) return null;
      return { kind: 'len', px, pct: 0 };
    }
    if (t === 'infinity') return { kind: 'num', v: Infinity };
    if (t === 'pi') return { kind: 'num', v: Math.PI };
    if (t === 'e') return { kind: 'num', v: Math.E };
    return null;
  };
  const r = expr();
  if (p !== toks.length) return null;
  return r;
}

function addSub(a: MathVal, b: MathVal, s: number): MathVal | null {
  if (a.kind === 'num' && b.kind === 'num') return { kind: 'num', v: a.v + s * b.v };
  if (a.kind === 'deg' && b.kind === 'deg') return { kind: 'deg', v: a.v + s * b.v };
  if (a.kind === 'len' && b.kind === 'len') return { kind: 'len', px: a.px + s * b.px, pct: a.pct + s * b.pct };
  if ((a.kind === 'len' || a.kind === 'fn') && (b.kind === 'len' || b.kind === 'fn')) {
    const fa = toFn(a), fb = toFn(b); if (!fa || !fb) return null;
    return { kind: 'fn', fn: (x) => fa(x) + s * fb(x) };
  }
  // 0 + length treated leniently
  if (a.kind === 'num' && a.v === 0) return s === 1 ? b : mulDiv(b, { kind: 'num', v: -1 }, '*');
  if (b.kind === 'num' && b.v === 0) return a;
  return null;
}
function mulDiv(a: MathVal, b: MathVal, op: '*' | '/'): MathVal | null {
  if (b.kind === 'num') {
    const k = op === '*' ? b.v : 1 / b.v;
    if (a.kind === 'num') return { kind: 'num', v: a.v * k };
    if (a.kind === 'deg') return { kind: 'deg', v: a.v * k };
    if (a.kind === 'len') return { kind: 'len', px: a.px * k, pct: a.pct * k };
    const f = a.fn; return { kind: 'fn', fn: f ? (x) => f(x) * k : null };
  }
  if (op === '*' && a.kind === 'num') return mulDiv(b, a, '*');
  if (op === '/' && a.kind === 'len' && b.kind === 'len' && b.pct === 0 && a.pct === 0) return { kind: 'num', v: a.px / b.px };
  return null;
}
function applyFn(fn: string, args: MathVal[]): MathVal | null {
  if (fn === 'calc' || fn === '-webkit-calc') return args[0];
  const allNum = args.every(a => a.kind === 'num');
  const allPx = args.every(a => a.kind === 'len' && a.pct === 0);
  const pick = (vals: number[]) => {
    if (fn === 'min') return Math.min(...vals);
    if (fn === 'max') return Math.max(...vals);
    if (fn === 'clamp') return Math.max(vals[0], Math.min(vals[1], vals[2]));
    return NaN;
  };
  if (fn === 'min' || fn === 'max' || fn === 'clamp') {
    if (allNum) return { kind: 'num', v: pick(args.map(a => (a as { v: number }).v)) };
    if (allPx) return { kind: 'len', px: pick(args.map(a => (a as { px: number }).px)), pct: 0 };
    const fns = args.map(toFn); if (fns.some(f => !f)) return null;
    return { kind: 'fn', fn: (x) => pick(fns.map(f => f!(x))) };
  }
  if (allNum) {
    const v = args.map(a => (a as { v: number }).v);
    switch (fn) {
      case 'round': return { kind: 'num', v: Math.round(v[0] / (v[1] ?? 1)) * (v[1] ?? 1) };
      case 'abs': return { kind: 'num', v: Math.abs(v[0]) };
      case 'sqrt': return { kind: 'num', v: Math.sqrt(v[0]) };
      case 'pow': return { kind: 'num', v: Math.pow(v[0], v[1]) };
      case 'sin': return { kind: 'num', v: Math.sin(v[0]) };
      case 'cos': return { kind: 'num', v: Math.cos(v[0]) };
      case 'mod': return { kind: 'num', v: v[0] % v[1] };
      case 'sign': return { kind: 'num', v: Math.sign(v[0]) };
    }
  }
  if (fn === 'round' && args[0].kind === 'len' && (!args[1] || args[1].kind === 'len')) {
    const a = args[0] as { px: number; pct: number }; const step = args[1] ? (args[1] as { px: number }).px : 1;
    if (a.pct === 0) return { kind: 'len', px: Math.round(a.px / step) * step, pct: 0 };
  }
  if (fn === 'abs' && args[0].kind === 'len') { const a = args[0]; return { kind: 'len', px: Math.abs(a.px), pct: Math.abs(a.pct) }; }
  return null;
}

function tokenizeMath(s: string): string[] | null {
  const toks: string[] = [];
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '(' || c === ')' || c === ',' || c === '*' || c === '/') { toks.push(c); i++; continue; }
    if (c === '+' || c === '-') {
      // sign of number if followed by digit and previous token is an operator / start
      const prev = toks[toks.length - 1];
      const isUnary = prev === undefined || prev === '(' || prev === ',' || /[+\-*/]$/.test(prev) || prev.endsWith('(');
      if (isUnary && /[\d.]/.test(s[i + 1] ?? '')) {
        const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?[a-z%]*/i.exec(s.slice(i));
        if (m) { toks.push(m[0]); i += m[0].length; continue; }
      }
      toks.push(c); i++; continue;
    }
    const fm = /^[a-z-]+\(/i.exec(s.slice(i));
    if (fm) { toks.push(fm[0]); i += fm[0].length; continue; }
    const m = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?[a-z%]*/i.exec(s.slice(i));
    if (m) { toks.push(m[0]); i += m[0].length; continue; }
    const w = /^[a-z-]+/i.exec(s.slice(i));
    if (w) { toks.push(w[0].toLowerCase()); i += w[0].length; continue; }
    return null;
  }
  return toks;
}

export function parseAngle(v: string): number | null {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|turn|grad)?$/i.exec(v.trim());
  if (m) {
    const n = parseFloat(m[1]);
    switch ((m[2] || 'deg').toLowerCase()) {
      case 'deg': return n;
      case 'rad': return (n * 180) / Math.PI;
      case 'turn': return n * 360;
      case 'grad': return n * 0.9;
    }
  }
  if (/^calc\(/i.test(v)) {
    const r = evalMath(v, { fontSize: 16, rootFontSize: 16, vw: 0, vh: 0 });
    if (r && r.kind === 'deg') return r.v;
    if (r && r.kind === 'num' && r.v === 0) return 0;
  }
  return null;
}

export function parseTime(v: string): number {
  v = v.trim();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(m?s)$/i.exec(v);
  if (!m) return 0;
  return m[2].toLowerCase() === 'ms' ? parseFloat(m[1]) : parseFloat(m[1]) * 1000;
}
