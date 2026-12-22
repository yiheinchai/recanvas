// CSS selector parsing, specificity and matching against virtual elements.

import { CElement, CNode, ELEMENT_NODE, TEXT_NODE, CText, cdoc } from '../dom';
import { isDisabled, isValid, validityOf, willValidate } from '../forms';

export type AttrOp = '' | '=' | '~=' | '|=' | '^=' | '$=' | '*=';
export interface Compound {
  tag: string | null; // lowercased or null (= *)
  ids: string[];
  classes: string[];
  attrs: { name: string; op: AttrOp; value: string; ci: boolean }[];
  pseudos: Pseudo[];
  pseudoElement: string | null;
}
export type Pseudo =
  | { kind: 'simple'; name: string }
  | { kind: 'list'; name: 'not' | 'is' | 'where' | 'has' | 'matches'; list: Complex[] }
  | { kind: 'nth'; name: string; a: number; b: number; of: Complex[] | null }
  | { kind: 'arg'; name: string; arg: string };
export interface Complex {
  // rightmost first: parts[0] is the subject; combinators[i] joins parts[i] (right) to parts[i+1] (left)
  parts: Compound[];
  combinators: string[];
  spec: number;
  pseudoElement: string | null;
  relative?: string; // for :has() relative selectors: leading combinator
}

export interface MatchState {
  hover: Set<CElement>;
  active: Set<CElement>;
  focus: CElement | null;
  focusVisible: boolean;
}
export const matchState: MatchState = { hover: new Set(), active: new Set(), focus: null, focusVisible: false };

// ---------------- parsing ----------------

function unescapeIdent(s: string): string {
  if (s.indexOf('\\') < 0) return s;
  return s.replace(/\\([0-9a-fA-F]{1,6}\s?|[\s\S])/g, (_m, e: string) => {
    if (/^[0-9a-fA-F]/.test(e)) return String.fromCodePoint(parseInt(e.trim(), 16));
    return e;
  });
}

const cache = new Map<string, Complex[] | null>();

export function parseSelectorList(text: string): Complex[] | null {
  const c = cache.get(text);
  if (c !== undefined) return c;
  let r: Complex[] | null;
  // (a single class: most of a utility style sheet)
  if (text.charCodeAt(0) === 46 && /^\.(?:[\w-]|\\[^0-9a-fA-F\s])+$/.test(text)) {
    r = [{ parts: [{ tag: null, ids: [], classes: [text.slice(1).replace(/\\(.)/g, '$1')], attrs: [], pseudos: [], pseudoElement: null }], combinators: [], spec: 1000, pseudoElement: null, relative: undefined }];
    cache.set(text, r);
    return r;
  }
  try { r = new Parser(text).list(); } catch { r = null; }
  cache.set(text, r);
  return r;
}

class Parser {
  i = 0;
  s: string;
  constructor(s: string) { this.s = s; }
  peek() { return this.s[this.i]; }
  eof() { return this.i >= this.s.length; }
  ws() { while (!this.eof() && /\s/.test(this.s[this.i])) this.i++; }
  ident(): string {
    const start = this.i;
    while (!this.eof()) {
      const ch = this.s[this.i];
      if (ch === '\\') { this.i += 2; continue; }
      if (/[\w\-\u00a0-\uffff]/.test(ch)) { this.i++; continue; }
      break;
    }
    return unescapeIdent(this.s.slice(start, this.i));
  }
  list(stopAtParen = false, relative = false): Complex[] {
    const out: Complex[] = [];
    for (;;) {
      this.ws();
      out.push(this.complex(relative));
      this.ws();
      if (this.eof()) break;
      if (this.peek() === ',') { this.i++; continue; }
      if (stopAtParen && this.peek() === ')') break;
      throw new Error('bad selector at ' + this.i + ': ' + this.s);
    }
    return out;
  }
  complex(relative = false): Complex {
    const parts: Compound[] = [];
    const combs: string[] = [];
    let rel: string | undefined;
    this.ws();
    if (relative && /[>+~]/.test(this.peek())) { rel = this.peek(); this.i++; this.ws(); }
    else if (relative) rel = ' ';
    parts.push(this.compound());
    for (;;) {
      const save = this.i;
      const hadWs = /\s/.test(this.peek() ?? '');
      this.ws();
      if (this.eof() || this.peek() === ',' || this.peek() === ')') { this.i = save; this.ws(); break; }
      let comb = ' ';
      if (/[>+~]/.test(this.peek())) { comb = this.peek(); this.i++; this.ws(); }
      else if (!hadWs) throw new Error('bad selector');
      parts.push(this.compound());
      combs.push(comb);
    }
    parts.reverse(); combs.reverse();
    const pe = parts[0].pseudoElement;
    const cx: Complex = { parts, combinators: combs, spec: 0, pseudoElement: pe, relative: rel };
    cx.spec = specificity(cx);
    return cx;
  }
  compound(): Compound {
    const c: Compound = { tag: null, ids: [], classes: [], attrs: [], pseudos: [], pseudoElement: null };
    let any = false;
    if (this.peek() === '*') { this.i++; any = true; }
    else if (/[\w\\-]/.test(this.peek() ?? '')) { c.tag = this.ident().toLowerCase(); any = true; }
    for (;;) {
      const ch = this.peek();
      if (ch === '#') { this.i++; c.ids.push(this.ident()); any = true; continue; }
      if (ch === '.') { this.i++; c.classes.push(this.ident()); any = true; continue; }
      if (ch === '[') { this.i++; c.attrs.push(this.attr()); any = true; continue; }
      if (ch === ':') {
        this.i++;
        if (this.peek() === ':') { this.i++; c.pseudoElement = this.ident().toLowerCase(); if (this.peek() === '(') this.skipParens(); any = true; continue; }
        const name = this.ident().toLowerCase();
        if (name === 'before' || name === 'after' || name === 'first-line' || name === 'first-letter') { c.pseudoElement = name; any = true; continue; }
        if (this.peek() === '(') {
          this.i++;
          if (name === 'not' || name === 'is' || name === 'where' || name === 'matches' || name === '-webkit-any' || name === 'has') {
            const list = this.list(true, name === 'has');
            this.ws(); if (this.peek() === ')') this.i++;
            c.pseudos.push({ kind: 'list', name: (name === '-webkit-any' ? 'is' : name) as 'is', list });
          } else if (name.startsWith('nth-')) {
            const start = this.i; let depth = 1;
            while (!this.eof() && depth) { if (this.s[this.i] === '(') depth++; else if (this.s[this.i] === ')') depth--; this.i++; }
            const arg = this.s.slice(start, this.i - 1).trim();
            const ofIdx = arg.search(/\s+of\s+/);
            const an = ofIdx >= 0 ? arg.slice(0, ofIdx) : arg;
            const [a, b] = parseNth(an);
            const of = ofIdx >= 0 ? new Parser(arg.slice(ofIdx).replace(/^\s+of\s+/, '')).list() : null;
            c.pseudos.push({ kind: 'nth', name, a, b, of });
          } else {
            const start = this.i; let depth = 1;
            while (!this.eof() && depth) { if (this.s[this.i] === '(') depth++; else if (this.s[this.i] === ')') depth--; this.i++; }
            c.pseudos.push({ kind: 'arg', name, arg: this.s.slice(start, this.i - 1).trim() });
          }
        } else c.pseudos.push({ kind: 'simple', name });
        any = true;
        continue;
      }
      break;
    }
    if (!any) throw new Error('empty compound in ' + this.s);
    return c;
  }
  skipParens() { let depth = 0; do { if (this.s[this.i] === '(') depth++; else if (this.s[this.i] === ')') depth--; this.i++; } while (!this.eof() && depth); }
  attr() {
    this.ws();
    const name = this.ident().toLowerCase();
    this.ws();
    let op: AttrOp = '';
    let value = '';
    let ci = false;
    const m = /^(=|~=|\|=|\^=|\$=|\*=)/.exec(this.s.slice(this.i));
    if (m) {
      op = m[1] as AttrOp; this.i += m[1].length; this.ws();
      const q = this.peek();
      if (q === '"' || q === "'") {
        let j = this.i + 1; let v = '';
        while (j < this.s.length && this.s[j] !== q) { if (this.s[j] === '\\') { v += this.s[j + 1]; j += 2; continue; } v += this.s[j]; j++; }
        value = v; this.i = j + 1;
      } else value = this.ident();
      this.ws();
      if (/[iIsS]/.test(this.peek()) && this.s[this.i + 1] !== undefined) { const f = this.peek(); if (f === 'i' || f === 'I') ci = true; this.i++; this.ws(); }
    }
    if (this.peek() === ']') this.i++;
    return { name, op, value, ci };
  }
}

function parseNth(s: string): [number, number] {
  s = s.replace(/\s+/g, '').toLowerCase();
  if (s === 'odd') return [2, 1];
  if (s === 'even') return [2, 0];
  const m = /^([+-]?\d*)n([+-]\d+)?$/.exec(s);
  if (m) {
    const a = m[1] === '' || m[1] === '+' ? 1 : m[1] === '-' ? -1 : parseInt(m[1], 10);
    return [a, m[2] ? parseInt(m[2], 10) : 0];
  }
  return [0, parseInt(s, 10) || 0];
}

function specOfList(list: Complex[]) { let m = 0; for (const c of list) m = Math.max(m, c.spec); return m; }
export function specificity(c: Complex): number {
  let a = 0, b = 0, d = 0;
  for (const p of c.parts) {
    a += p.ids.length;
    b += p.classes.length + p.attrs.length;
    if (p.tag) d++;
    if (p.pseudoElement) d++;
    for (const ps of p.pseudos) {
      if (ps.kind === 'simple' || ps.kind === 'arg') b++;
      else if (ps.kind === 'nth') { b++; if (ps.of) { const s = specOfList(ps.of); a += Math.floor(s / 1e6); b += Math.floor(s / 1e3) % 1e3; d += s % 1e3; } }
      else if (ps.name === 'where') { /* zero */ }
      else { const s = specOfList(ps.list); a += Math.floor(s / 1e6); b += Math.floor(s / 1e3) % 1e3; d += s % 1e3; }
    }
  }
  return a * 1e6 + b * 1e3 + d;
}

// ---------------- matching ----------------

function attrMatch(el: CElement, a: Compound['attrs'][number]) {
  let v = el.getAttribute(a.name);
  if (v == null) {
    // live properties reflected as attributes
    if (a.name === 'value' && el.localName === 'input') v = el.value; else return false;
  }
  if (a.op === '') return true;
  let want = a.value;
  if (a.ci) { v = v.toLowerCase(); want = want.toLowerCase(); }
  switch (a.op) {
    case '=': return v === want;
    case '~=': return v.split(/\s+/).includes(want);
    case '|=': return v === want || v.startsWith(want + '-');
    case '^=': return want !== '' && v.startsWith(want);
    case '$=': return want !== '' && v.endsWith(want);
    case '*=': return want !== '' && v.includes(want);
  }
  return false;
}

function elementChildren(p: CNode): CElement[] { return p.childNodes.filter(c => c.nodeType === ELEMENT_NODE) as CElement[]; }

function nthIndex(el: CElement, ofType: boolean, fromEnd: boolean, of: Complex[] | null): number {
  const p = el.parentNode;
  if (!p) return 1;
  if (!ofType && !of) { const i = el._elIndex(); return fromEnd ? p._elCount() - i : i + 1; }
  let sibs = elementChildren(p);
  if (ofType) sibs = sibs.filter(s => s.localName === el.localName);
  if (of) sibs = sibs.filter(s => matchesList(s, of));
  const i = sibs.indexOf(el);
  return fromEnd ? sibs.length - i : i + 1;
}
function nthOk(a: number, b: number, idx: number) {
  if (a === 0) return idx === b;
  const n = (idx - b) / a;
  return Number.isInteger(n) && n >= 0;
}

function isEmpty(el: CElement) {
  return !el.childNodes.some(c => c.nodeType === ELEMENT_NODE || (c.nodeType === TEXT_NODE && (c as CText).data.length > 0));
}

const FORM_TAGS = new Set(['button', 'input', 'select', 'textarea', 'optgroup', 'option', 'fieldset']);

function pseudoMatch(el: CElement, p: Pseudo, scope: CElement | null): boolean {
  if (p.kind === 'list') {
    if (p.name === 'not') return !p.list.some(c => matchComplex(el, c, scope));
    if (p.name === 'has') return p.list.some(c => hasMatch(el, c));
    return p.list.some(c => matchComplex(el, c, scope));
  }
  if (p.kind === 'nth') {
    const ofType = p.name.endsWith('of-type');
    const fromEnd = p.name.startsWith('nth-last');
    return nthOk(p.a, p.b, nthIndex(el, ofType, fromEnd, p.of));
  }
  if (p.kind === 'arg') {
    if (p.name === 'lang') return (el.closest('[lang]')?.getAttribute('lang') ?? 'en').startsWith(p.arg);
    if (p.name === 'dir') return p.arg === (el.closest('[dir="rtl"],[dir="ltr"]')?.getAttribute('dir') ?? 'ltr');
    if (p.name === 'state') return false;
    return false;
  }
  switch (p.name) {
    case 'hover': return matchState.hover.has(el);
    case 'active': return matchState.active.has(el);
    case 'focus': return matchState.focus === el;
    case 'focus-visible': return matchState.focus === el && (matchState.focusVisible || isTextField(el));
    case 'focus-within': { const f = matchState.focus; return !!f && el.contains(f); }
    case 'root': return el === cdoc.documentElement;
    case 'scope': return scope ? el === scope : el === cdoc.documentElement;
    case 'first-child': return nthIndex(el, false, false, null) === 1;
    case 'last-child': return nthIndex(el, false, true, null) === 1;
    case 'only-child': return !!el.parentNode && el.parentNode._elCount() === 1;
    case 'first-of-type': return nthIndex(el, true, false, null) === 1;
    case 'last-of-type': return nthIndex(el, true, true, null) === 1;
    case 'only-of-type': return nthIndex(el, true, false, null) === 1 && nthIndex(el, true, true, null) === 1;
    case 'empty': return isEmpty(el);
    case 'disabled': return isDisabled(el);
    case 'enabled': return FORM_TAGS.has(el.localName) && !isDisabled(el);
    case 'checked': return (el.localName === 'input' && (el.type === 'checkbox' || el.type === 'radio') && el.checked) || (el.localName === 'option' && el.selected);
    case 'indeterminate': return el.localName === 'input' ? (el.type === 'checkbox' ? el.indeterminate : el.type === 'radio' && !radioGroup(el).some(r => r.checked)) : el.localName === 'progress' && !el.hasAttribute('value');
    case 'placeholder-shown': return (el.localName === 'input' || el.localName === 'textarea') && el.hasAttribute('placeholder') && el.value === '';
    case 'read-only': return !(isTextField(el) && !el.readOnly && !isDisabled(el)) && !isEditable(el);
    case 'read-write': return (isTextField(el) && !el.readOnly && !isDisabled(el)) || isEditable(el);
    case 'required': return /^(input|select|textarea)$/.test(el.localName) && el.hasAttribute('required');
    case 'optional': return /^(input|select|textarea)$/.test(el.localName) && !el.hasAttribute('required');
    case 'valid': return VALIDATED.test(el.localName) && isValid(el);
    case 'invalid': return VALIDATED.test(el.localName) && !isValid(el);
    case 'user-valid': return (el as CElement & { _touched?: boolean })._touched === true && willValidate(el) && isValid(el);
    case 'user-invalid': return (el as CElement & { _touched?: boolean })._touched === true && willValidate(el) && !isValid(el);
    case 'in-range': case 'out-of-range': {
      if (el.localName !== 'input' || (!el.hasAttribute('min') && !el.hasAttribute('max')) || !willValidate(el)) return false;
      const v = validityOf(el); return (v.rangeOverflow || v.rangeUnderflow) === (p.name === 'out-of-range');
    }
    case 'default': return el.localName === 'option' ? el.hasAttribute('selected') : el.localName === 'input' ? /^(checkbox|radio)$/.test(el.type) && el.hasAttribute('checked') : el.localName === 'button' && el.type === 'submit' && el.form?.querySelector('button:not([type]),[type="submit"]') === el;
    case 'link': case 'any-link': return (el.localName === 'a' || el.localName === 'area') && el.hasAttribute('href');
    case 'target': return location.hash.length > 1 && el.id !== '' && el.id === decodeHash();
    case 'target-within': { const t = location.hash.length > 1 ? cdoc.getElementById(decodeHash()) : null; return !!t && el.contains(t); }
    case 'modal': return el._topLayer === 'modal';
    case 'popover-open': return el._topLayer === 'popover';
    case 'defined': return true;
    case 'open': return el.hasAttribute('open');
    case 'host': return false;
    case 'horizontal': case 'vertical': case 'decrement': case 'increment': case 'start': case 'end': case 'double-button': case 'single-button': case 'no-button': case 'corner-present': case 'window-inactive': return false;
    default: return false;
  }
}

const VALIDATED = /^(button|input|select|textarea|form|fieldset)$/;
const decodeHash = () => { try { return decodeURIComponent(location.hash.slice(1)); } catch { return location.hash.slice(1); } };
const radioGroup = (el: CElement): CElement[] => (el.name ? (el.form ?? cdoc.documentElement).querySelectorAll('input[type="radio"]').filter(r => r.name === el.name) : [el]);
const isEditable = (el: CElement) => { const h = el.closest('[contenteditable]'); return !!h && h.getAttribute('contenteditable') !== 'false'; };

export function isTextField(el: CElement) {
  if (el.localName === 'textarea') return true;
  if (el.localName !== 'input') return false;
  const t = el.type;
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file', 'image', 'hidden'].includes(t);
}

function compoundMatch(el: CElement, c: Compound, scope: CElement | null): boolean {
  if (c.tag && c.tag !== '*' && (el.isSvg ? el.localName.toLowerCase() : el.localName) !== c.tag) return false;
  for (const id of c.ids) if (el.getAttribute('id') !== id) return false;
  if (c.classes.length) {
    const cls = el.getAttribute('class');
    if (!cls) return false;
    const list = classSet(el, cls);
    for (const k of c.classes) if (!list.has(k)) return false;
  }
  for (const a of c.attrs) if (!attrMatch(el, a)) return false;
  for (const p of c.pseudos) if (!pseudoMatch(el, p, scope)) return false;
  return true;
}

const classSets = new Map<string, Set<string>>();
/** The element's class tokens (cached on it, for its current class attribute). */
export function classSet(el: CElement, cls: string): Set<string> {
  const e = el as CElement & { _clsS?: string; _clsSet?: Set<string> };
  if (e._clsS === cls) return e._clsSet!;
  let set = classSets.get(cls);
  if (!set) { if (classSets.size > 20000) classSets.clear(); set = new Set(cls.split(/\s+/).filter(Boolean)); classSets.set(cls, set); }
  e._clsS = cls; e._clsSet = set;
  return set;
}

function matchFrom(el: CElement, cx: Complex, idx: number, scope: CElement | null): boolean {
  if (!compoundMatch(el, cx.parts[idx], scope)) return false;
  if (idx === cx.parts.length - 1) return true;
  const comb = cx.combinators[idx];
  if (comb === '>') {
    const p = el.parentNode;
    return !!p && p.nodeType === ELEMENT_NODE && matchFrom(p, cx, idx + 1, scope);
  }
  if (comb === ' ') {
    for (let p = el.parentNode; p && p.nodeType === ELEMENT_NODE; p = p.parentNode) if (matchFrom(p, cx, idx + 1, scope)) return true;
    return false;
  }
  if (comb === '+') {
    const s = el.previousElementSibling;
    return !!s && matchFrom(s, cx, idx + 1, scope);
  }
  if (comb === '~') {
    for (let s = el.previousElementSibling; s; s = s.previousElementSibling) if (matchFrom(s, cx, idx + 1, scope)) return true;
    return false;
  }
  return false;
}

export function matchComplex(el: CElement, cx: Complex, scope: CElement | null = null): boolean {
  return matchFrom(el, cx, 0, scope);
}
export function matchesList(el: CElement, list: Complex[], scope: CElement | null = null) {
  for (const c of list) if (matchComplex(el, c, scope)) return true;
  return false;
}

function hasMatch(el: CElement, cx: Complex): boolean {
  const rel = cx.relative ?? ' ';
  const test = (cand: CElement) => matchComplex(cand, cx, el) && relAnchored(cand, cx, el, rel);
  if (rel === '+') { const s = el.nextElementSibling; return !!s && test(s); }
  if (rel === '~') { for (let s = el.nextElementSibling; s; s = s.nextElementSibling) if (test(s)) return true; return false; }
  if (rel === '>') { for (const c of el.children) if (test(c)) return true; return false; }
  const walk = (n: CElement): boolean => { for (const c of n.children) { if (test(c) || walk(c)) return true; } return false; };
  return walk(el);
}
// For :has(), the leftmost compound must be related to the anchor by `rel`.
function relAnchored(cand: CElement, cx: Complex, anchor: CElement, rel: string): boolean {
  if (cx.parts.length === 1) {
    if (rel === '>') return cand.parentNode === anchor;
    if (rel === ' ') return anchor.contains(cand) && cand !== anchor;
    return true;
  }
  // multi-part relative selectors: accept if candidate within anchor (approximation)
  return anchor.contains(cand) || cand.parentNode === anchor.parentNode;
}

// ---------------- querySelector over the virtual tree ----------------

export function querySelectorAll(root: CNode, sel: string, first: boolean): CElement[] {
  const list = parseSelectorList(sel);
  if (!list) throw new DOMException(`'${sel}' is not a valid selector`, 'SyntaxError');
  const out: CElement[] = [];
  if (list.every(x => x.pseudoElement)) return out;
  const scope = root.nodeType === ELEMENT_NODE ? root as CElement : null;
  // one compound of tag, ids and classes (most queries): tested directly against the attributes
  const one = list.length === 1 && list[0].parts.length === 1 ? list[0].parts[0] : null;
  const plain = one && !one.attrs.length && !one.pseudos.length ? one : null;
  const test = plain ? (e: CElement) => {
    if (plain.tag && plain.tag !== '*' && (e.isSvg ? e.localName.toLowerCase() : e.localName) !== plain.tag) return false;
    for (const id of plain.ids) if (e.attrs.get('id') !== id) return false;
    if (plain.classes.length) {
      const cls = e.attrs.get('class');
      if (!cls) return false;
      const set = classSet(e, cls);
      for (const k of plain.classes) if (!set.has(k)) return false;
    }
    return true;
  } : (e: CElement) => matchesList(e, list, scope);
  const walk = (n: CNode): boolean => {
    for (const c of n.childNodes) {
      if (c.nodeType !== ELEMENT_NODE) continue;
      const e = c as CElement;
      if (test(e)) { out.push(e); if (first) return true; }
      if (walk(e)) return true;
    }
    return false;
  };
  walk(root);
  return out;
}
