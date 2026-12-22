// The cascade: rule indexing, matching, declaration ordering and computed style.

import { CElement, CNode, ELEMENT_NODE, CText, TEXT_NODE } from '../dom';
import { collectDocumentSheets, collectInlineSheets, type Rule, type SheetData, type Decl, type PropertyReg } from './sheet';
import { matchComplex, classSet, type Complex } from './selector';
import { ComputedStyle, INHERITED, INHERITED_PROPS, PROP_KEY, applyLonghand, expand, finalizeStyle, substituteAll, type ComputeEnv } from './computed';
import { UA_CSS, controlDefaults } from './ua';
import { matchesContainer, evalCondition, type ContainerQuery } from './containers';
import { SelectorDeps } from './deps';
import { splitDeclarations } from '../dom';
import { rootEm, type LenCtx, viewportUnits } from './values';

interface Index {
  byId: Map<string, Rule[]>;
  byClass: Map<string, Rule[]>;
  byTag: Map<string, Rule[]>;
  /** Rules whose subject has only attribute tests, by the first attribute's name (only elements with it qualify). */
  byAttr: Map<string, Rule[]>;
  rest: Rule[];
}

function emptyIndex(): Index { return { byId: new Map(), byClass: new Map(), byTag: new Map(), byAttr: new Map(), rest: [] }; }
function addToIndex(ix: Index, r: Rule) {
  const c = r.sel.parts[0];
  const push = (m: Map<string, Rule[]>, k: string) => { let a = m.get(k); if (!a) m.set(k, (a = [])); a.push(r); };
  if (c.ids.length) push(ix.byId, c.ids[0]);
  else if (c.classes.length) push(ix.byClass, c.classes[0]);
  else if (c.tag) push(ix.byTag, c.tag);
  else if (c.attrs.length) push(ix.byAttr, c.attrs[0].name);
  else ix.rest.push(r);
}

type RuleA = Rule & { anc?: string[] | null };
/** Classes and ids the selector needs on the element's ancestors (the compounds joined by descendant and child
 * combinators above the subject): with none of an element's ancestors carrying one, the rule cannot match it. */
function ancestorTokens(r: RuleA): string[] | null {
  if (r.anc !== undefined) return r.anc;
  return (r.anc = complexTokens(r.sel, null));
}
type RuleP = Rule & { par?: string[] | null };
/** Classes the selector needs on the element's parent (a child combinator above the subject, also inside a subject
 * :is()/:where() of one selector). */
function parentClasses(r: RuleP): string[] | null {
  if (r.par !== undefined) return r.par;
  const of = (cx: Complex): string[] | null => {
    let out: string[] | null = null;
    for (const ps of cx.parts[0].pseudos) if (ps.kind === 'list' && (ps.name === 'where' || ps.name === 'is') && ps.list.length === 1) { const o = of(ps.list[0]); if (o) (out ??= []).push(...o); }
    if (cx.parts.length > 1 && cx.combinators[0] === '>' && cx.parts[1].classes.length) (out ??= []).push(...cx.parts[1].classes);
    return out;
  };
  return (r.par = of(r.sel));
}
/** Longest attribute value kept as an ancestor token (the filter and the selectors agree on it). */
const ATTR_TOKEN_MAX = 64;
function complexTokens(cx: Complex, out: string[] | null): string[] | null {
  const p = cx.parts, cb = cx.combinators;
  // a subject that is :is()/:where() of one selector needs that selector's ancestors too
  for (const ps of p[0].pseudos) if (ps.kind === 'list' && (ps.name === 'where' || ps.name === 'is') && ps.list.length === 1) out = complexTokens(ps.list[0], out);
  for (let i = 1; i < p.length; i++) {
    const comb = cb[i - 1];
    if (comb !== ' ' && comb !== '>') break;
    for (const k of p[i].classes) (out ??= []).push('c' + k);
    for (const k of p[i].ids) (out ??= []).push('i' + k);
    for (const a of p[i].attrs) {
      (out ??= []).push('a' + a.name);
      if (a.op === '=' && !a.ci && a.value.length <= ATTR_TOKEN_MAX) out.push('a' + a.name + '=' + a.value);
    }
  }
  return out;
}

/** The rules in one rule set and not the other (true when keyframes or registered properties changed, or too many). */
function diffRules(old: SheetData, now: SheetData): true | SheetChange {
  const differ = (a: Map<string, unknown>, b: Map<string, unknown>) => {
    const out: string[] = [];
    for (const [k, v] of a) if (!b.has(k) || (b.get(k) !== v && JSON.stringify(b.get(k)) !== JSON.stringify(v))) out.push(k);
    for (const k of b.keys()) if (!a.has(k)) out.push(k);
    return out;
  };
  if (differ(old.props, now.props).length) return true;
  const names = differ(old.keyframes, now.keyframes);
  // (a rule read from the same CSSOM rule as before is the same rule)
  const ids = new Map<object, number>();
  const sig = (r: Rule) => {
    const src = (r as Rule & { src?: object }).src;
    if (!src) return JSON.stringify([r.sel, r.pseudo, r.media, r.containers, r.layer, r.decls]);
    let id = ids.get(src);
    if (id === undefined) { id = ids.size; ids.set(src, id); }
    return id + '|' + r.layer + '|' + r.spec + '|' + (r.pseudo ?? '') + '|' + (r.media ? r.media.join() : '') + (r.containers ? JSON.stringify(r.containers) : '') + '|' + (r as Rule & { text?: string }).text;
  };
  const left = new Map<string, Rule[]>();
  for (const r of old.rules) { const k = sig(r); const l = left.get(k); if (l) l.push(r); else left.set(k, [r]); }
  const changed: Rule[] = [];
  for (const r of now.rules) { const l = left.get(sig(r)); if (l && l.length) l.pop(); else { changed.push(r); if (changed.length > 64) return true; } }
  for (const l of left.values()) { changed.push(...l); if (changed.length > 64) return true; }
  return { rules: changed, names };
}
/** Rules that came, went or changed, and the names of keyframes that did. */
export interface SheetChange { rules: Rule[]; names: string[] }

/** Styles that copy a non-inherited property from their parent (`inherit`): restyled whenever the parent is. */
export const explicitInherit = new WeakSet<ComputedStyle>();

/** Inherited properties no other computed value depends on: when only these change on a parent, a child that does not
 * set them itself just takes the parent's new value (no cascade needed). CSS name → computed key. */
export const INDEPENDENT: [string, keyof ComputedStyle][] = [['pointer-events', 'pointerEvents'], ['cursor', 'cursor'], ['user-select', 'userSelect'], ['visibility', 'visibility']];
const INDEPENDENT_KEYS = new Set<string>(INDEPENDENT.map(([, k]) => k));

/** How what a child inherits changed between `a` and `b`: false (not at all), the independent keys that changed, or true. */
export function inheritedChange(a: ComputedStyle, b: ComputedStyle): boolean | (keyof ComputedStyle)[] {
  if (a.display !== b.display) return true;
  const ar = a as unknown as Record<string, unknown>, br = b as unknown as Record<string, unknown>;
  let keys: (keyof ComputedStyle)[] | null = null;
  for (const k of INHERITED) {
    const x = ar[k], y = br[k];
    if (x === y) continue;
    if (typeof x === 'object' && typeof y === 'object' && JSON.stringify(x) === JSON.stringify(y)) continue;
    if (!INDEPENDENT_KEYS.has(k)) return true;
    (keys ??= []).push(k);
  }
  if (a.vars !== b.vars) {
    if (a.vars.size !== b.vars.size) return true;
    for (const [k, v] of a.vars) if (b.vars.get(k) !== v) return true;
  }
  return keys ?? false;
}

/** True when a child computed against `b` could differ from one computed against `a`. */
export function inheritedDiffer(a: ComputedStyle, b: ComputedStyle): boolean {
  if (a.display !== b.display) return true;
  const ar = a as unknown as Record<string, unknown>, br = b as unknown as Record<string, unknown>;
  for (const k of INHERITED) {
    const x = ar[k], y = br[k];
    if (x === y) continue;
    if (typeof x === 'object' && typeof y === 'object' && JSON.stringify(x) === JSON.stringify(y)) continue;
    return true;
  }
  if (a.vars !== b.vars) {
    if (a.vars.size !== b.vars.size) return true;
    for (const [k, v] of a.vars) if (b.vars.get(k) !== v) return true;
  }
  return false;
}

/** Style-sharing key of a computed style: equal keys mean equal computed values (see StyleEngine.compute). Styles
 * written to after the cascade (animations, inherited-property patches) lose their key. */
export const styleKey = new WeakMap<ComputedStyle, number>();
/** A computed style was changed in place: it no longer equals what its key describes. */
export function dropStyleKey(cs: ComputedStyle) { styleKey.delete(cs); }
/** Styles whose non-inherited values were changed in place (by an animation): children still share by the key, except
 * those that copy a non-inherited value with `inherit`. */
const ownChanged = new WeakSet<ComputedStyle>();
/** An animation wrote `keys` into `cs`. */
export function styleWritten(cs: ComputedStyle, keys: Iterable<string>) {
  for (const k of keys) if (INHERITED_SET.has(k)) { styleKey.delete(cs); return; }
  ownChanged.add(cs);
}
const INHERITED_SET = new Set<string>(INHERITED as string[]);

type RuleX = Rule & { simple?: boolean };
/** A rule whose selector is one compound of tag/id/classes only: whether it matches depends on those alone. */
function isSimpleRule(r: RuleX): boolean {
  if (r.simple === undefined) { const p = r.sel.parts; r.simple = p.length === 1 && !p[0].attrs.length && !p[0].pseudos.length; }
  return r.simple;
}
/** Candidate rules for one (pseudo, tag, id, class) combination, in cascade order: the simple ones already known to
 * match, the others (flagged) still to be matched per element. */
interface MatchEntry { id: number; rules: Rule[]; complex: boolean[] | null; sig: string;
  /** Results where the ancestors settle every rule, by the ancestors' signature (AncestorFilter.sig); for the others,
   * the rules left to test on each element (indices). */
  under: Map<number, Under>; results: Map<string, Matched> }
interface Under { done: Matched | null; test: Int32Array; bits: string }
/** The rules that match an element, and the styles they gave under each parent style (elements with no inline style). */
interface Matched { rules: Rule[]; sig: string; content: boolean; styles: Map<number, ComputedStyle>;
  /** The same before the final adjustments, for elements that only add inline declarations. */
  raws: Map<string, { cs: ComputedStyle; em: boolean }> | null;
  /** Some rules are in `@container` rules: what is left of them, by which of their conditions hold. */
  within: Map<string, Matched> | null }
const matched = (rules: Rule[], sig: string): Matched => ({ rules, sig, content: rules.some(r => r.decls.some(d => d.name === 'content')), styles: new Map(), raws: null, within: rules.some(r => r.containers) ? new Map() : null });
/** Does the element's ancestor chain alone decide whether the rule matches (its subject has only a tag, an id and
 * classes, which the entry's key fixes)? */
function byAncestors(r: RuleX & { chain?: boolean }): boolean {
  if (r.chain === undefined) {
    const p = r.sel.parts;
    r.chain = !p[0].attrs.length && p.every(c => !c.pseudos.length) && r.sel.combinators.every(c => c === ' ' || c === '>');
  }
  return r.chain;
}

/** The ancestors of the element being styled, kept by the engine's top-down restyle. */
export class AncestorFilter {
  on = false;
  private chain: CElement[] = [];
  /** Tokens (see complexTokens) some ancestor has; collected when a signature is new, and kept while the chain is. */
  private m: Set<string> | null = null;
  has(t: string) {
    if (!this.m) { this.m = new Set(); for (const el of this.chain) this.tokens(el, this.m); }
    return this.m.has(t);
  }
  private tokens(el: CElement, m: Set<string>) {
    const id = el.attrs.get('id');
    if (id) m.add('i' + id);
    const cls = el.attrs.get('class');
    if (cls) for (const c of classSet(el, cls)) m.add('c' + c);
    for (const [k, v] of el.attrs) {
      if (k === 'class' || k === 'id') continue;
      m.add('a' + k);
      if (v.length <= ATTR_TOKEN_MAX && k !== 'style') m.add('a' + k + '=' + v);
    }
    if (el.inlineStyle.size) m.add('astyle');
  }
  /** Signature of the chain: equal for elements whose ancestors have the same tags, ids, classes and attributes. */
  sig = 0;
  private stack: number[] = [];
  private seq = 0;
  private sigs = new Map<string, number>();
  /** Attributes some selector tests on an ancestor (the others do not matter to the signature). */
  attrs: Set<string> = new Set();
  push(el: CElement) {
    this.chain.push(el); this.m = null;
    this.stack.push(this.sig);
    let k = this.sig + '\n' + (el.isSvg ? 's' : '') + el.localName + '\n' + (el.attrs.get('id') ?? '') + '\n' + (el.attrs.get('class') ?? '');
    for (const [n, v] of el.attrs) if (this.attrs.has(n)) k += '\n' + n + '=' + v;
    if (el.inlineStyle.size && this.attrs.has('style')) k += '\nstyle=' + el.getAttribute('style');
    let id = this.sigs.get(k);
    if (id === undefined) { if (this.sigs.size > 50000) this.sigs.clear(); id = ++this.seq; this.sigs.set(k, id); }
    this.sig = id;
  }
  pop() { this.chain.pop(); this.m = null; this.sig = this.stack.pop() ?? 0; }
  clear() { this.chain.length = 0; this.m = null; this.stack.length = 0; this.sig = 0; }
}
let entrySeq = 0;

/** Styles in the sharing cache: elements with equal styles hold the same object, which is never written to. */
const sharedStyles = new WeakSet<ComputedStyle>();
/** A style several elements share: it never changes, so what is worked out from it can be kept. */
export function isShared(cs: ComputedStyle) { return sharedStyles.has(cs); }
export function markShared(cs: ComputedStyle) { sharedStyles.add(cs); }
/** A style that may be written to in place: `cs` itself, or a copy when it is shared. */
export function ownStyle(cs: ComputedStyle): ComputedStyle {
  if (!sharedStyles.has(cs)) return cs;
  const c = cloneStyle(cs), id = styleKey.get(cs);
  if (id !== undefined) styleKey.set(c, id);
  return c;
}

/** Copies every field of a style into a fresh one, compiled to direct property copies (Object.assign over this many
 * fields is several times slower). Styles only ever hold the class's own fields. */
const copyStyle: (c: ComputedStyle, t: ComputedStyle) => void = (() => {
  const keys = Object.keys(new ComputedStyle());
  try {
    if (keys.every(k => /^[A-Za-z_$][\w$]*$/.test(k))) return new Function('c', 't', keys.map(k => `c.${k}=t.${k};`).join('')) as (c: ComputedStyle, t: ComputedStyle) => void;
  } catch { /* no eval (CSP): fall back */ }
  return (c: ComputedStyle, t: ComputedStyle) => { Object.assign(c, t); };
})();

/** Copies the inherited fields, compiled in the same way. */
const inheritStyle: (c: ComputedStyle, p: ComputedStyle) => void = (() => {
  const keys = INHERITED as string[];
  try {
    if (keys.every(k => /^[A-Za-z_$][\w$]*$/.test(k))) return new Function('c', 'p', keys.map(k => `c.${k}=p.${k};`).join('')) as (c: ComputedStyle, p: ComputedStyle) => void;
  } catch { /* no eval (CSP): fall back */ }
  return (c: ComputedStyle, p: ComputedStyle) => { for (const k of keys) (c as unknown as Record<string, unknown>)[k] = (p as unknown as Record<string, unknown>)[k]; };
})();

export function cloneStyle(tpl: ComputedStyle): ComputedStyle {
  const c = new ComputedStyle();
  copyStyle(c, tpl);
  if (explicitInherit.has(tpl)) explicitInherit.add(c);
  return c;
}

const UA_LAYER = -1;
const INLINE_ORDER = 1e12;

export interface Viewport { w: number; h: number }

export class StyleEngine {
  doc: SheetData = { rules: [], keyframes: new Map(), props: new Map() };
  ua: Rule[] = [];
  inline: SheetData = { rules: [], keyframes: new Map(), props: new Map() };
  inlineKey = '';
  index: Index = emptyIndex();
  pseudoIndex: Index = emptyIndex();
  mediaCache = new Map<string, boolean>();
  vp: Viewport = { w: 0, h: 0 };
  private rfs = 16;
  get rootFontSize() { return this.rfs; }
  set rootFontSize(v: number) { if (v === this.rfs) return; this.rfs = v; rootEm.px = v; if (this.matchCache) for (const e of this.matchCache.values()) for (const m of e.results.values()) { for (const k of [m, ...(m.within?.values() ?? [])]) { k.styles.clear(); k.raws = null; } } }
  generation = 0;

  /** The browser's own rules, read with the page's at the first restyle: the app starts without waiting for it. */
  private loadUa() {
    const tmp: Rule[] = [];
    const c = collectInlineSheets([UA_CSS, controlDefaults()], -1e6, { rules: [], keyframes: new Map(), props: new Map() });
    for (const r of c.rules) { r.layer = UA_LAYER; tmp.push(r); }
    this.ua = tmp;
  }

  /** Re-read the document's sheets. Returns true when everything must restyle, or the rules added or removed (only
   * the elements they match need restyling). */
  reloadDocumentSheets(): true | SheetChange {
    if (!this.ua.length) this.loadUa();
    const old = this.doc, now = collectDocumentSheets();
    const d = diffRules(old, now);
    if (d !== true && !d.rules.length && !d.names.length && this.generation && old.rules.length === now.rules.length) return d; // (the same sheets)
    this.doc = now;
    this.rebuildIndex();
    return d;
  }

  /** Take the page's <style> elements' text. Returns false when nothing changed, the rules added or removed when only
   * style rules changed (so only the elements they match need restyling), or true when everything must restyle. */
  setInlineStyles(texts: string[]): boolean | SheetChange {
    const key = texts.join('\u0000');
    if (key === this.inlineKey) return false;
    // pages come and go with the same style sheets: what was worked out for each set of rules is kept
    this.sets.delete(this.inlineKey);
    this.sets.set(this.inlineKey, { inline: this.inline, deps: this.deps, index: this.index, pseudoIndex: this.pseudoIndex, matchCache: this.matchCache, styleCache: this.styleCache, keyIds: this.keyIds, containerQueries: this.containerQueries, attrs: this.ancestors.attrs });
    if (this.sets.size > 8) this.sets.delete(this.sets.keys().next().value!);
    this.inlineKey = key;
    const old = this.inline, known = this.sets.get(key);
    if (known) { Object.assign(this, known); this.ancestors.attrs = known.attrs; this.generation++; }
    else {
      this.inline = collectInlineSheets(texts, 1e7, this.doc);
      this.matchCache = new Map(); this.styleCache = new Map(); this.keyIds = new Map();
      this.buildIndex();
    }
    return diffRules(old, this.inline);
  }
  /** Elements under `root` that a rule in `rules` matches as things stand. */
  /** The elements a change of the style sheets may restyle. */
  matching(root: CElement, { rules, names }: SheetChange): CElement[] {
    const out: CElement[] = [];
    if (!rules.length && !names.length) return out;
    const walk = (el: CElement) => {
      const a = el.computed?.animationName;
      if (names.length && a && a !== 'none' && names.some(n => a.includes(n))) out.push(el);
      else for (const r of rules) if (matchComplex(el, r.sel)) { out.push(el); break; }
      for (const c of el.childNodes) if (c.nodeType === ELEMENT_NODE) walk(c as CElement);
    };
    walk(root);
    return out;
  }

  get keyframes() { return this.inline.keyframes.size ? this.inline.keyframes : this.doc.keyframes; }
  get registered(): Map<string, PropertyReg> { return this.inline.props.size ? this.inline.props : this.doc.props; }

  deps: SelectorDeps = new SelectorDeps([]);
  /** Matched-rule candidates per (pseudo, tag, id, class string); valid for one rule set and viewport. */
  private matchCache = new Map<string, MatchEntry>();
  /** Computed styles by sharing key, and the key ids. */
  private styleCache = new Map<string, ComputedStyle | null>();
  private keyIds = new Map<string, number>();
  private nextKeyId = 0;
  /** Counters for the perf harness: results reused unchanged, shared from the cache, computed, computed without a key. */
  stats = { reuse: 0, hit: 0, miss: 0, nokey: 0 };
  keyOf(cs: ComputedStyle) { return styleKey.get(cs); }
  /** Rules and caches by the page's <style> texts. */
  private sets = new Map<string, { inline: SheetData; deps: SelectorDeps; index: Index; pseudoIndex: Index; matchCache: Map<string, MatchEntry>; styleCache: Map<string, ComputedStyle | null>; keyIds: Map<string, number>; containerQueries: ContainerQuery[]; attrs: Set<string> }>();
  clearCaches() { this.sets?.clear(); this.matchCache.clear(); this.styleCache.clear(); this.keyIds.clear(); }
  clearMedia() { this.mediaCache.clear(); this.clearCaches(); }
  rebuildIndex() {
    this.clearCaches();
    this.buildIndex();
  }
  private buildIndex() {
    this.deps = new SelectorDeps([this.ua, this.doc.rules, this.inline.rules]);
    this.ancestors.attrs = new Set();
    const attrs = this.ancestors.attrs;
    const read = (cx: Complex, from: number) => cx.parts.forEach((c, i) => {
      if (i >= from) for (const a of c.attrs) attrs.add(a.name);
      for (const q of c.pseudos) { if (q.kind === 'list') for (const x of q.list) read(x, 0); else if (q.kind === 'nth' && q.of) for (const x of q.of) read(x, 0); }
    });
    for (const list of [this.ua, this.doc.rules, this.inline.rules]) for (const r of list) read(r.sel, 1);
    const seen = new Set<string>();
    this.containerQueries = [];
    for (const list of [this.doc.rules, this.inline.rules]) for (const r of list) for (const q of r.containers ?? []) if (!seen.has(q.test)) { seen.add(q.test); this.containerQueries.push(q); }
    this.index = emptyIndex();
    this.pseudoIndex = emptyIndex();
    for (const list of [this.ua, this.doc.rules, this.inline.rules]) {
      for (const r of list) addToIndex(r.pseudo ? this.pseudoIndex : this.index, r);
    }
    this.generation++;
  }

  setViewport(w: number, h: number, key: string) {
    if (w === this.vp.w && h === this.vp.h && key === this.vpKey) return false;
    this.vpKey = key;
    this.vp = { w, h };
    let changed = viewportUnits.used;
    for (const [m, was] of this.mediaCache) if (this.queries.get(m)!.matches !== was) changed = true;
    if (changed) this.clearMedia();
    return changed;
  }
  private vpKey = '';
  private queries = new Map<string, MediaQueryList>();
  /** The answer to some `@media` condition changed (the window's size, dark mode, printing, reduced motion). */
  onMedia?: () => void;

  mediaOk(media: string[] | null): boolean {
    if (!media) return true;
    for (const m of media) {
      let ok = this.mediaCache.get(m);
      if (ok === undefined) {
        let q = this.queries.get(m);
        if (!q) { q = window.matchMedia(m); this.queries.set(m, q); q.addEventListener?.('change', e => { if (this.mediaCache.has(m) && this.mediaCache.get(m) !== e.matches) { this.clearMedia(); this.onMedia?.(); } }); }
        ok = q.matches; this.mediaCache.set(m, ok);
      }
      if (!ok) return false;
    }
    return true;
  }

  candidates(el: CElement, ix: Index): Rule[] {
    const out: Rule[] = [];
    const id = el.getAttribute('id');
    if (id) { const a = ix.byId.get(id); if (a) out.push(...a); }
    const cls = el.getAttribute('class');
    if (cls) for (const c of classSet(el, cls)) { const a = ix.byClass.get(c); if (a) out.push(...a); }
    const tag = el.isSvg ? el.localName.toLowerCase() : el.localName;
    const t = ix.byTag.get(tag); if (t) out.push(...t);
    for (const [k, a] of ix.byAttr) if (el.hasAttribute(k)) out.push(...a);
    out.push(...ix.rest);
    return out;
  }
  /** Which attribute-indexed rule groups apply to an element (part of its match cache key). */
  private attrKey(el: CElement, ix: Index): string {
    let k = '';
    for (const n of el.attrs.keys()) if (ix.byAttr.has(n)) k += n + ' ';
    if (el.inlineStyle.size && ix.byAttr.has('style') && !el.attrs.has('style')) k += 'style ';
    return k;
  }
  /** Ancestors of the element being matched, when the restyle walk keeps them. */
  readonly ancestors = new AncestorFilter();

  private matchEntry(el: CElement, pseudo: string | null): MatchEntry {
    const tag = el.isSvg ? el.localName.toLowerCase() : el.localName;
    const ix = pseudo ? this.pseudoIndex : this.index;
    const key = (pseudo ?? '') + '\u0001' + tag + '\u0001' + (el.attrs.get('id') ?? '') + '\u0001' + (el.attrs.get('class') ?? '') + '\u0001' + this.attrKey(el, ix);
    let e = this.matchCache.get(key);
    if (e) return e;
    const cands = this.candidates(el, ix);
    const rules: Rule[] = [];
    for (const r of cands) {
      if (pseudo && r.pseudo !== pseudo) continue;
      if (!this.mediaOk(r.media)) continue;
      if (isSimpleRule(r)) { if (matchComplex(el, r.sel)) rules.push(r); continue; }
      // a subject that is :host (never, in a document) or :root (only the html element) is settled here
      const sub = r.sel.parts[0].pseudos;
      if (sub.some(q => q.kind === 'simple' && (q.name === 'host' || (q.name === 'root' && tag !== 'html')))) continue;
      rules.push(r);
    }
    rules.sort((a, b) => a.layer - b.layer || a.spec - b.spec || a.order - b.order);
    let complex: boolean[] | null = null;
    for (let i = 0; i < rules.length; i++) if (!isSimpleRule(rules[i])) (complex ??= new Array(rules.length).fill(false))[i] = true;
    e = { id: ++entrySeq, rules, complex, sig: '', under: new Map(), results: new Map() };
    if (!complex) { e.sig = String(e.id); e.results.set('', matched(rules, e.sig)); }
    this.matchCache.set(key, e);
    return e;
  }

  /** The rules matching an element (or its pseudo-element) in cascade order, and a signature of that list. */
  matchInfo(el: CElement, pseudo: string | null): Matched {
    const m = this.matchAll(el, pseudo);
    if (!m.within) return m;
    const from = pseudo ? el : el.parentNode as CElement | null;
    let bits = '';
    for (const r of m.rules) if (r.containers) bits += r.containers.every(q => matchesContainer(from, q)) ? '1' : '0';
    let w = m.within.get(bits);
    if (!w) { let i = 0; w = matched(m.rules.filter(r => !r.containers || bits[i++] === '1'), m.sig + '@' + bits); w.within = null; m.within.set(bits, w); }
    return w;
  }
  /** The conditions of the page's `@container` rules, and which of them a container of this size meets. */
  containerQueries: ContainerQuery[] = [];
  met(el: CElement, size: { w: number; h: number }): string {
    let s = '';
    for (const q of this.containerQueries) s += evalCondition(q.test, size, el.computed!.containerType, el) ? '1' : '0';
    return s;
  }
  private matchAll(el: CElement, pseudo: string | null): Matched {
    const e = this.matchEntry(el, pseudo);
    if (!e.complex) return e.results.get('')!;
    const anc = this.ancestors.on ? this.ancestors : null;
    let u: Under | undefined = anc ? e.under.get(anc.sig) : undefined;
    if (!u) {
      // what the ancestors decide: '1' matches, '0' cannot match, '?' has to be tested on the element
      let bits = '';
      const test: number[] = [];
      for (let i = 0; i < e.rules.length; i++) {
        const r = e.rules[i];
        if (!e.complex[i]) { bits += '1'; continue; }
        const need = anc ? ancestorTokens(r) : null;
        if (need && !need.every(t => anc!.has(t))) { bits += '0'; continue; }
        const par = parentClasses(r);
        if (par) {
          const pe = el.parentNode, pc = pe && pe.nodeType === ELEMENT_NODE ? pe.attrs.get('class') : undefined;
          const set = pc ? classSet(pe!, pc) : null;
          if (!set || !par.every(c => set.has(c))) { bits += '0'; continue; }
        }
        if (byAncestors(r)) { bits += matchComplex(el, r.sel) ? '1' : '0'; continue; }
        test.push(i); bits += '?';
      }
      u = { done: test.length ? null : this.result(e, bits), test: Int32Array.from(test), bits };
      if (anc) { if (e.under.size > 2000) e.under.clear(); e.under.set(anc.sig, u); }
    }
    if (u.done) return u.done;
    let bits = '', at = 0;
    for (const i of u.test) { bits += u.bits.slice(at, i) + (matchComplex(el, e.rules[i].sel) ? '1' : '0'); at = i + 1; }
    return this.result(e, bits + u.bits.slice(at));
  }
  private result(e: MatchEntry, bits: string): Matched {
    let m = e.results.get(bits);
    if (!m) { m = matched(e.rules.filter((_r, i) => bits[i] === '1'), e.id + ':' + bits); e.results.set(bits, m); }
    return m;
  }

  matchedRules(el: CElement, pseudo: string | null): Rule[] {
    return this.matchInfo(el, pseudo).rules;
  }

  /** Ordered declarations (lowest priority first). */
  declarations(el: CElement, pseudo: string | null, rules: Rule[] = this.matchedRules(el, pseudo)): Decl[] {
    const normal: Decl[] = [];
    const important: { d: Decl; layer: number; spec: number; order: number }[] = [];
    for (const r of rules) for (const d of r.decls) {
      if (d.important) important.push({ d, layer: r.layer, spec: r.spec, order: r.order });
      else normal.push(d);
    }
    if (!pseudo) {
      for (const [k, v] of el.inlineStyle) {
        if (el.inlineImportant.has(k)) important.push({ d: { name: k, value: v, important: true }, layer: 2e9, spec: 0, order: INLINE_ORDER });
        else normal.push({ name: k, value: v, important: false });
      }
      // SVG presentation attributes (lowest author priority: prepend)
      if (el.isSvg) {
        const pres: Decl[] = [];
        for (const [k, v] of el.attrs) if (SVG_PRESENTATION.has(k)) pres.push({ name: k, value: k === 'font-size' && /^\s*[\d.]+\s*$/.test(v) ? v.trim() + 'px' : v, important: false });
        if (pres.length) normal.unshift(...pres);
      }
      // HTML presentational hints
      const hints = presentationalHints(el);
      if (hints.length) normal.unshift(...hints);
    }
    if (important.length) {
      // important: unlayered < later layers < earlier layers < inline; UA important highest
      important.sort((a, b) => {
        const la = a.layer === 2e9 ? 3e9 : a.layer === UA_LAYER ? 4e9 : -a.layer;
        const lb = b.layer === 2e9 ? 3e9 : b.layer === UA_LAYER ? 4e9 : -b.layer;
        return la - lb || a.spec - b.spec || a.order - b.order;
      });
      for (const i of important) normal.push(i.d);
    }
    return normal;
  }

  /** Do two styles have equal values? (set by the engine) */
  equal: (a: ComputedStyle, b: ComputedStyle) => boolean = () => false;
  private childVarsCache = new WeakMap<Map<string, string>, Map<string, string>>();
  private rootVars: Map<string, string> | null = null;
  private childVarsEpoch = -1;
  /** Variables inherited from a parent's map: registered non-inheriting properties start from their initial value. */
  childVars(parentVars: Map<string, string> | null): Map<string, string> {
    const reg = this.registered;
    if (this.childVarsEpoch !== reg.size) { this.childVarsEpoch = reg.size; this.childVarsCache = new WeakMap(); this.rootVars = null; }
    if (!parentVars || !parentVars.size) {
      if (!this.rootVars) { const v = new Map<string, string>(); for (const [n, r] of reg) if (r.initial != null) v.set(n, r.initial); this.rootVars = v; }
      return this.rootVars;
    }
    let v = this.childVarsCache.get(parentVars);
    if (!v) {
      let changed = false;
      for (const [n, r] of reg) if (!r.inherits && parentVars.has(n) && parentVars.get(n) !== (r.initial ?? undefined)) { changed = true; break; }
      if (!changed) v = parentVars;
      else {
        v = new Map(parentVars);
        for (const [n, r] of reg) if (!r.inherits && v.has(n)) { if (r.initial != null) v.set(n, r.initial); else v.delete(n); }
      }
      this.childVarsCache.set(parentVars, v);
    }
    return v;
  }

  lenCtx(fontSize: number, style?: ComputedStyle): LenCtx {
    return { style, fontSize, rootFontSize: this.rootFontSize, vw: this.vp.w, vh: this.vp.h };
  }

  /** Compute style for an element (or one of its pseudo-elements) given its parent's computed style. Elements with the
   * same matched rules, inline style and presentational attributes under parents with the same style share one
   * result (never written to in place, see ownStyle); `prev` is returned as is when nothing changed. */
  compute(el: CElement, parent: ComputedStyle | null, pseudo: string | null = null, parentDisplay: string | null = null, prev: ComputedStyle | null = null): ComputedStyle | null {
    const m = this.matchInfo(el, pseudo);
    if (pseudo && !m.rules.length) return null;
    // ::before/::after without a content declaration generate nothing (as in browsers, which do not create them)
    if ((pseudo === 'before' || pseudo === 'after') && !m.content) return null;
    const pk = parent ? styleKey.get(parent) : 0;
    // nothing of its own to tell it from the last element with these rules under this parent style
    const plain = parent && pk !== undefined && (pseudo || (!el.inlineStyle.size && !el.isSvg && !el.attrs.has('align') && !HINT_TAGS.has(el.localName))) && !ownChanged.has(parent);
    if (plain) {
      const hit = m.styles.get(pk!);
      if (hit) {
        if (prev && prev !== hit && styleKey.get(prev) === styleKey.get(hit) && !ownChanged.has(prev)) { this.stats.reuse++; return prev; }
        this.stats.hit++;
        return hit;
      }
    }
    let key: string | null = null;
    if (pk !== undefined) {
      const isRoot = !pseudo && (el.parentNode == null || el.localName === 'html');
      key = m.sig + '|' + pk + '|' + (pseudo ?? '') + '|' + parentDisplay + '|' + (isRoot ? 'R' + this.rootFontSize : this.rootFontSize);
      if (!pseudo) {
        if (el.inlineStyle.size) key += '|s' + el.getAttribute('style');
        if (el.isSvg) { for (const [k, v] of el.attrs) if (SVG_PRESENTATION.has(k) || k === 'width' || k === 'height') key += '|' + k + '=' + v; }
        else if (HINT_TAGS.has(el.localName) || el.attrs.has('align')) for (const k of ['width', 'height', 'align']) { const v = el.attrs.get(k); if (v != null) key += '|' + k + '=' + v; }
      }
      const id = this.keyIds.get(key);
      if (id !== undefined) {
        if (prev && styleKey.get(prev) === id && !ownChanged.has(prev)) { this.stats.reuse++; return prev; }
        const hit = this.styleCache.get(key);
        if (hit === null) return null;
        if (hit && !(parent && ownChanged.has(parent) && explicitInherit.has(hit))) {
          if (isRoot) this.rootFontSize = hit.fontSize;
          this.stats.hit++;
          if (plain) m.styles.set(pk!, hit);
          return hit;
        }
      }
    }
    const inlined = key && parent && !pseudo && el.inlineStyle.size ? this.withInline(el, m, parent, pk!, parentDisplay) : null;
    const decls = inlined ? NO_DECLS : this.declarations(el, pseudo, m.rules);
    if (key && this.styleCache.size > 20000) this.clearCaches();
    if (pseudo && !decls.length) { if (key) { this.keyIds.set(key, ++this.nextKeyId); this.styleCache.set(key, null); } return null; }
    const cs = inlined ?? this.computeFromDecls(decls, parent, el, pseudo, parentDisplay);
    if (key) this.stats.miss++; else this.stats.nokey++;
    if (key && parent && ownChanged.has(parent) && explicitInherit.has(cs)) key = null;
    // other rules (a :hover one that sets nothing here) but the same values: the style it had serves, and with it all
    // that is known about elements under it
    if (key && prev && sharedStyles.has(prev) && !ownChanged.has(prev) && prev.vars === cs.vars && explicitInherit.has(prev) === explicitInherit.has(cs) && this.equal(prev, cs)) {
      this.keyIds.set(key, styleKey.get(prev)!);
      this.styleCache.set(key, prev);
      if (plain) m.styles.set(pk!, prev);
      return prev;
    }
    if (key) {
      let id = this.keyIds.get(key);
      if (id === undefined) { id = ++this.nextKeyId; this.keyIds.set(key, id); }
      this.styleCache.set(key, cs);
      sharedStyles.add(cs);
      if (plain) m.styles.set(pk!, cs);
      styleKey.set(cs, id);
    }
    return cs;
  }

  /** The style of an element whose inline declarations only add to what its rules give (where sizes, spacing and
   * colours are set inline, elements with the same rules differ in these alone): the rules' part is computed once. Null when
   * an inline declaration can change what others compute to (font size, custom properties), or loses to a rule. */
  private withInline(el: CElement, m: Matched, parent: ComputedStyle, pk: number, parentDisplay: string | null): ComputedStyle | null {
    if (el.isSvg || el.inlineImportant.size || el.attrs.has('align') || HINT_TAGS.has(el.localName) || el.localName === 'html') return null;
    for (const k of el.inlineStyle.keys()) if (k.startsWith('--') || INLINE_BASE.has(k)) return null;
    const fs = el.inlineStyle.get('font-size');
    let raw = m.raws?.get(pk + '|' + parentDisplay);
    if (!raw) {
      if (m.rules.some(r => r.decls.some(d => d.important))) return null;
      const decls = this.ruleDecls(m.rules), cs = this.computeFromDecls(decls, parent, el, null, parentDisplay, true);
      // (do the rules use lengths relative to the font size?)
      raw = { cs, em: decls.some(d => { const v = d.value.includes('var(') ? substituteAll(d.value, n => cs.vars.get(n)) ?? '' : d.value; return FONT_RELATIVE.test(v) || (v.includes('%') && /^(line-height|letter-spacing|word-spacing)$/.test(d.name)); }) };
      (m.raws ??= new Map()).set(pk + '|' + parentDisplay, raw);
    }
    if (raw.em && (fs !== undefined || el.inlineStyle.has('font-family'))) return null;
    const cs = cloneStyle(raw.cs);
    const env: ComputeEnv = { ctx: this.lenCtx(cs.fontSize, cs), parent, isRoot: false };
    for (const [css, key] of INDEPENDENT) {
      const v = el.inlineStyle.get(css);
      if (v != null && !/^\s*(inherit|unset)\s*$/i.test(v) && !cs.specifiedKeys?.includes(key)) cs.specifiedKeys = [...(cs.specifiedKeys ?? []), key];
    }
    if (fs !== undefined) { this.applyInline(cs, 'font-size', fs, { ...env, ctx: this.lenCtx(parent.fontSize, parent) }); env.ctx = this.lenCtx(cs.fontSize, cs); }
    for (const n of FONT_PROPS) { const v = el.inlineStyle.get(n); if (v !== undefined) this.applyInline(cs, n, v, env); }
    for (const [name, value] of el.inlineStyle) if (name !== 'font-size' && !FONT_PROPS.includes(name)) this.applyInline(cs, name, value, env);
    if (cs.textAlign === '-webkit-center') cs.textAlign = parent.textAlign === 'start' ? 'center' : parent.textAlign;
    if (/currentcolor/i.test(cs.color)) cs.color = cs.color.replace(/currentcolor/gi, parent.color);
    finalizeStyle(cs, env, parentDisplay);
    return cs;
  }
  private applyInline(cs: ComputedStyle, name: string, value: string, env: ComputeEnv) {
    {
      if (value.includes('var(') || value.includes('env(')) { for (const [ln] of expand(name, 'initial')) this.applyDecl(cs, ln, `\u0001${name}\u0001${value}`, env); }
      else for (const [ln, lv] of expand(name, value)) this.applyDecl(cs, ln, lv, env);
    }
  }
  private ruleDecls(rules: Rule[]): Decl[] { const out: Decl[] = []; for (const r of rules) for (const d of r.decls) out.push(d); return out; }

  /** Write one longhand (or, marked, a shorthand still holding var()) into a style. */
  private applyDecl(cs: ComputedStyle, name: string, raw: string, env: ComputeEnv) {
    const parent = env.parent, R = cs as unknown as Record<string, unknown>;
    let v: string | null = raw;
    if (raw.charCodeAt(0) === 1) {
      const [, sh, val] = raw.split('\u0001');
      const s = substituteAll(val, n => cs.vars.get(n));
      v = s == null ? null : expand(sh, s).find(([n]) => n === name)?.[1] ?? null;
    }
    const inherited = INHERITED_PROPS.has(name);
    if (v == null) v = 'unset';
    const lv = v.trim().toLowerCase();
    if (lv === 'inherit' || (inherited && (lv === 'unset' || lv === 'revert' || lv === 'revert-layer'))) {
      const key = PROP_KEY[name];
      if (!inherited) explicitInherit.add(cs);
      if (key && parent) R[key] = (parent as unknown as Record<string, unknown>)[key];
      else if (key) R[key] = (INITIAL as unknown as Record<string, unknown>)[key];
      if (name === 'border-spacing' && parent) cs.borderSpacingV = parent.borderSpacingV;
      return;
    }
    if (lv === 'initial' || lv === 'unset' || lv === 'revert' || lv === 'revert-layer') {
      const key = PROP_KEY[name];
      if (key) R[key] = (INITIAL as unknown as Record<string, unknown>)[key];
      return;
    }
    if (!applyLonghand(cs, name, v, env)) {
      // invalid at computed-value time → unset
      const key = PROP_KEY[name];
      if (!key) return;
      R[key] = inherited && parent ? (parent as unknown as Record<string, unknown>)[key] : (INITIAL as unknown as Record<string, unknown>)[key];
    }
  }

  computeFromDecls(decls: Decl[], parent: ComputedStyle | null, el: CElement, pseudo: string | null, parentDisplay: string | null, raw = false): ComputedStyle {
    // last declaration wins per longhand
    const spec = new Map<string, string>();
    const customs = new Map<string, string>();
    for (const d of decls) {
      if (d.name.startsWith('--')) { customs.set(d.name, d.value); continue; }
      if (d.value.includes('var(') || d.value.includes('env(')) {
        // pending substitution: store against the shorthand's longhands
        const longs = expand(d.name, 'initial');
        for (const [ln] of longs) spec.set(ln, `\u0001${d.name}\u0001${d.value}`);
        continue;
      }
      for (const [ln, lv] of expand(d.name, d.value)) spec.set(ln, lv);
    }
    const cs = new ComputedStyle();
    // which independent inherited properties this element sets itself (inherit/unset still follow the parent)
    for (const [css, key] of INDEPENDENT) {
      const v = spec.get(css);
      if (v != null && !/^\s*(inherit|unset)\s*$/i.test(v)) (cs.specifiedKeys ??= []).push(key);
    }
    const isRoot = !pseudo && el.parentNode == null ? true : el.localName === 'html' && !pseudo;
    // inherit
    if (parent) inheritStyle(cs, parent);
    // custom properties
    const reg = this.registered;
    // the variables a child starts from are the same for every child of a parent: build them once and share
    // them (copy on write) when the element declares no custom properties of its own
    let vars: Map<string, string> = this.childVars(parent ? parent.vars : null);
    if (customs.size) {
      vars = new Map(vars);
      // resolve var() within custom properties using the element's own map (with cycle detection)
      const raw = new Map(customs);
      const resolving = new Set<string>();
      const resolved = new Map<string, string | undefined>();
      const lookup = (n: string): string | undefined => {
        if (resolved.has(n)) return resolved.get(n);
        if (raw.has(n)) {
          if (resolving.has(n)) return undefined;
          resolving.add(n);
          let v = raw.get(n)!;
          const lvv = v.trim().toLowerCase();
          if (lvv === 'inherit') v = parent?.vars.get(n) ?? '';
          else if (lvv === 'initial' || lvv === 'unset') v = reg.get(n)?.initial ?? '';
          const s = substituteAll(v, lookup);
          resolving.delete(n);
          const out = s == null ? (reg.get(n)?.initial ?? undefined) : s;
          resolved.set(n, out);
          return out;
        }
        return vars.get(n);
      };
      for (const n of raw.keys()) {
        const v = lookup(n);
        if (v === undefined) vars.delete(n); else vars.set(n, v.trim());
      }
    }
    cs.vars = vars;
    const env: ComputeEnv = { ctx: this.lenCtx(parent ? parent.fontSize : 16, parent ?? undefined), parent, isRoot };
    const apply = (name: string, raw: string) => this.applyDecl(cs, name, raw, env);
    // font-size first (em basis), then root font size, then the rest
    const fs = spec.get('font-size');
    if (fs !== undefined) apply('font-size', fs);
    if (isRoot) this.rootFontSize = cs.fontSize;
    env.ctx = this.lenCtx(cs.fontSize, cs);
    // (what `ch` and `ex` are measured in)
    for (const n of FONT_PROPS) { const v = spec.get(n); if (v !== undefined) apply(n, v); }
    const lh = spec.get('line-height');
    for (const [name, raw] of spec) {
      if (name === 'font-size' || name === 'line-height' || FONT_PROPS.includes(name)) continue;
      apply(name, raw);
    }
    if (lh !== undefined) apply('line-height', lh);
    // currentcolor inside the color property refers to the inherited colour
    if (cs.textAlign === '-webkit-center') cs.textAlign = !parent || parent.textAlign === 'start' ? 'center' : parent.textAlign;
    if (/currentcolor/i.test(cs.color)) cs.color = cs.color.replace(/currentcolor/gi, parent ? parent.color : 'rgb(0, 0, 0)');
    if (!raw) finalizeStyle(cs, env, parentDisplay);
    return cs;
  }
}

const INITIAL = new ComputedStyle();
const NO_DECLS: Decl[] = [];
const FONT_PROPS = ['font-family', 'font-weight', 'font-style', 'font-stretch'];
/** Inline properties other values are computed from. */
const INLINE_BASE = new Set(['font', 'all', 'zoom', 'direction', 'writing-mode']);
const FONT_RELATIVE = /(?:^|[^\w])-?\d*\.?\d+(?:em|ex|ch|lh|cap|ic)\b/i;

const HINT_TAGS = new Set(['img', 'canvas', 'video', 'iframe', 'td', 'th', 'table', 'col']);
const SVG_PRESENTATION = new Set(['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'fill-opacity',
  'opacity', 'fill-rule', 'stop-color', 'stop-opacity', 'font-size', 'font-family', 'font-weight', 'text-anchor', 'dominant-baseline', 'visibility', 'display', 'transform-origin', 'vector-effect', 'stroke-miterlimit', 'color', 'clip-path', 'filter', 'pointer-events', 'cursor', 'letter-spacing', 'word-spacing', 'font-style', 'overflow']);

function presentationalHints(el: CElement): Decl[] {
  if (el.isSvg) {
    const out: Decl[] = [];
    if (el.localName === 'svg') {
      const w = el.getAttribute('width'), h = el.getAttribute('height');
      if (w != null) out.push({ name: 'width', value: /^[\d.]+$/.test(w) ? w + 'px' : w, important: false });
      if (h != null) out.push({ name: 'height', value: /^[\d.]+$/.test(h) ? h + 'px' : h, important: false });
    }
    return out;
  }
  const out: Decl[] = [];
  const add = (name: string, value: string) => out.push({ name, value, important: false });
  const dim = (v: string) => /^\d+(\.\d+)?$/.test(v.trim()) ? v.trim() + 'px' : /^\d+(\.\d+)?%$/.test(v.trim()) ? v.trim() : null;
  switch (el.localName) {
    case 'img': case 'canvas': case 'video': case 'iframe': case 'td': case 'th': case 'table': case 'col': {
      const w = el.getAttribute('width'), h = el.getAttribute('height');
      if (w != null) { const d = dim(w); if (d) add('width', d); }
      if (h != null) { const d = dim(h); if (d) add('height', d); }
      if (el.localName === 'img' && w != null && h != null && parseFloat(h) > 0) add('aspect-ratio', `auto ${parseFloat(w)} / ${parseFloat(h)}`);
      break;
    }
  }
  const align = el.getAttribute('align');
  if (align && (el.localName === 'td' || el.localName === 'th' || el.localName === 'p' || el.localName === 'div')) add('text-align', align);
  return out;
}

export function parseInlineStyleText(text: string): Decl[] {
  return splitDeclarations(text).map(([name, value, important]) => ({ name, value, important }));
}

export function collectStyleTexts(root: CNode): string[] {
  const out: string[] = [];
  const walk = (n: CNode) => {
    for (const c of n.childNodes) {
      if (c.nodeType !== ELEMENT_NODE) continue;
      const e = c as CElement;
      if (e.localName === 'style' && !e.isSvg) {
        out.push(e.childNodes.filter(k => k.nodeType === TEXT_NODE).map(k => (k as CText).data).join(''));
        continue;
      }
      walk(e);
    }
  };
  walk(root);
  return out;
}
