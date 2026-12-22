// Collects style rules from the page's stylesheets (CSSOM, used purely as a
// parser) and from <style> elements inside the virtual tree (parsed with
// constructable stylesheets, which never touch the document).

import { parseSelectorList, type Complex } from './selector';
import { splitDeclarations } from '../dom';
import type { ContainerQuery } from './containers';

export interface Decl { name: string; value: string; important: boolean }
export interface Rule {
  sel: Complex;
  pseudo: string | null;
  layer: number; // larger = later layer; unlayered = 1e9
  order: number;
  decls: Decl[];
  media: string[] | null;
  /** The `@container` conditions around the rule. */
  containers: ContainerQuery[] | null;
  spec: number;
}
export interface Keyframes { name: string; frames: { offsets: number[]; decls: Decl[]; easing?: string }[] }
export interface PropertyReg { name: string; inherits: boolean; initial: string | null; syntax: string }

export interface SheetData {
  rules: Rule[];
  keyframes: Map<string, Keyframes>;
  props: Map<string, PropertyReg>;
}

const UNLAYERED = 1e9;

/** Parsed declarations of CSSOM style rules (the rule objects stay the same while their sheet is unchanged). */
const declCache = new WeakMap<CSSRule, Decl[]>();

/** A rule whose declarations are read when it first matches something: most of a page's rules never do. */
class LazyRule implements Rule {
  pseudo: string | null; spec: number; media: string[] | null; containers: ContainerQuery[] | null = null;
  sel: Complex; text: string; src: CSSStyleRule; layer: number; order: number;
  constructor(sel: Complex, text: string, src: CSSStyleRule, layer: number, order: number, media: string[]) {
    this.sel = sel; this.text = text; this.src = src; this.layer = layer; this.order = order;
    this.pseudo = sel.pseudoElement; this.spec = sel.spec; this.media = media.length ? media : null;
  }
  get decls(): Decl[] {
    let d = declCache.get(this.src);
    if (!d) { d = parseDecls(this.src.style.cssText); declCache.set(this.src, d); }
    return d;
  }
}

/** The page's rules for the parts of the browser's own controls: a control measured for its size needs them. */
export const controlParts = new Set<string>();
const PARTS = /::-(webkit-(date|calendar|clear|inner-spin|outer-spin|search|file)|moz-(focus|file))[\w-]*/;

class Collector {
  rules: Rule[] = [];
  keyframes = new Map<string, Keyframes>();
  props = new Map<string, PropertyReg>();
  layerOrder = new Map<string, number>();
  layerSeq = 0;
  order: number;
  private containers: ContainerQuery[] | null = null;
  private scope: { start: string; end: string | null } | null = null;
  constructor(startOrder: number) { this.order = startOrder; }

  layerIndex(path: string): number {
    if (!path) return UNLAYERED;
    let i = this.layerOrder.get(path);
    if (i === undefined) {
      // register ancestors first
      const parts = path.split('.');
      for (let k = 1; k < parts.length; k++) this.layerIndex(parts.slice(0, k).join('.'));
      i = ++this.layerSeq;
      this.layerOrder.set(path, i);
    }
    return i;
  }

  // nested layers: sort key so that a parent's own rules come after its sublayers
  private keys = new Map<string, number>();
  layerKey(path: string): number {
    if (!path) return UNLAYERED;
    return this.keys.get(path) ?? this.makeKey(path);
  }
  private makeKey(path: string): number {
    const parts = path.split('.');
    // top-level layer index dominates; sublayer refines
    let key = 0;
    let scale = 1e6;
    for (let k = 1; k <= parts.length; k++) {
      key += this.layerIndex(parts.slice(0, k).join('.')) * scale;
      scale /= 1000;
    }
    // parent's own (unlayered-within-parent) rules: add 999*scale
    this.keys.set(path, key);
    return key;
  }

  walk(list: CSSRuleList, layer: string, media: string[], parentSel: string | null) {
    for (const r of Array.from(list)) this.rule(r, layer, media, parentSel);
  }

  rule(r: CSSRule, layer: string, media: string[], parentSel: string | null) {
    if (r instanceof CSSStyleRule) {
      let selText = r.selectorText;
      if (this.scope && /^:where\(/.test(parentSel ?? '') && !selText.includes('&')) selText = inScope(selText, this.scope);
      else if (parentSel != null) selText = resolveNested(selText, parentSel);
      if (PARTS.test(selText) && !media.length) for (const one of selText.split(/,(?![^(]*\))/)) if (PARTS.test(one)) controlParts.add(`${one.trim()}{${r.style.cssText}}`);
      {
        const list = parseSelectorList(selText);
        if (list) {
          const order = this.order++, lk = this.layerKey(layer);
          for (const sel of list) { const l = new LazyRule(sel, selText, r, lk, order, media); l.containers = this.containers; this.rules.push(l); }
        }
      }
      if (r.cssRules && r.cssRules.length) this.walk(r.cssRules, layer, media, selText);
      return;
    }
    const ctor = (r as { constructor: { name: string } }).constructor.name;
    if (ctor === 'CSSNestedDeclarations') {
      const decls = parseDecls((r as unknown as { style: CSSStyleDeclaration }).style.cssText);
      if (decls.length && parentSel) this.addRule(parentSel, decls, layer, media);
      return;
    }
    if (r instanceof CSSMediaRule) {
      this.walk(r.cssRules, layer, [...media, r.conditionText || r.media.mediaText], parentSel);
      return;
    }
    if (r instanceof CSSSupportsRule) {
      let ok = false;
      try { ok = CSS.supports(r.conditionText); } catch { ok = false; }
      if (ok) this.walk(r.cssRules, layer, media, parentSel);
      return;
    }
    if (typeof CSSLayerBlockRule !== 'undefined' && r instanceof CSSLayerBlockRule) {
      const name = r.name || `__anon${this.order++}`;
      const path = layer ? `${layer}.${name}` : name;
      this.layerIndex(path);
      this.walk(r.cssRules, path, media, parentSel);
      return;
    }
    if (typeof CSSLayerStatementRule !== 'undefined' && r instanceof CSSLayerStatementRule) {
      for (const n of r.nameList) this.layerIndex(layer ? `${layer}.${n}` : n);
      return;
    }
    if (r instanceof CSSImportRule) {
      try { if (r.styleSheet) this.walk(r.styleSheet.cssRules, r.layerName != null ? (layer ? `${layer}.${r.layerName}` : r.layerName) : layer, r.media.mediaText ? [...media, r.media.mediaText] : media, null); } catch { /* cross-origin */ }
      return;
    }
    if (r instanceof CSSKeyframesRule) {
      const frames: Keyframes['frames'] = [];
      for (const kf of Array.from(r.cssRules) as CSSKeyframeRule[]) {
        const offsets = kf.keyText.split(',').map(t => { t = t.trim(); return t === 'from' ? 0 : t === 'to' ? 1 : parseFloat(t) / 100; });
        const decls = parseDecls(kf.style.cssText);
        frames.push({ offsets, decls, easing: decls.find(d => d.name === 'animation-timing-function')?.value });
      }
      this.keyframes.set(r.name, { name: r.name, frames });
      return;
    }
    if (typeof CSSPropertyRule !== 'undefined' && r instanceof CSSPropertyRule) {
      this.props.set(r.name, { name: r.name, inherits: r.inherits, initial: r.initialValue ?? null, syntax: r.syntax });
      return;
    }
    if (typeof CSSContainerRule !== 'undefined' && r instanceof CSSContainerRule) {
      const was = this.containers;
      // (each condition is asked of its own container)
      this.containers = [...(was ?? []), { name: r.containerName || null, test: r.containerQuery || r.conditionText }];
      this.walk(r.cssRules, layer, media, parentSel);
      this.containers = was;
      return;
    }
    if (ctor === 'CSSScopeRule') {
      const sc = r as unknown as { start: string | null; end: string | null; cssRules: CSSRuleList };
      const was = this.scope;
      this.scope = { start: sc.start ?? ':root', end: sc.end };
      this.walk(sc.cssRules, layer, media, `:where(${this.scope.start})`);
      this.scope = was;
      return;
    }
    if (ctor === 'CSSStartingStyleRule') return;
    // font-face, page, etc: ignored
  }

  addRule(selText: string, decls: Decl[], layer: string, media: string[]) {
    const list = parseSelectorList(selText);
    if (!list) return;
    const order = this.order++;
    const lk = this.layerKey(layer);
    for (const sel of list) {
      this.rules.push({ sel, pseudo: sel.pseudoElement, layer: lk, order, decls, media: media.length ? media : null, containers: this.containers, spec: sel.spec });
    }
  }
}

/** A selector of an `@scope` rule: its subject has to be in the scope, and not in what the scope leaves out. */
function inScope(sel: string, { start, end }: { start: string; end: string | null }): string {
  const list = (v: string, tail: string) => splitTopLevelCommas(v).map(x => x.trim() + tail).join(', ');
  const test = `:where(${start}, ${list(start, ' *')})${end ? `:where(:not(${end}, ${list(end, ' *')}))` : ''}`;
  return splitTopLevelCommas(sel).map(x => {
    const t = x.trim().replace(/:scope\b/g, `:where(${start})`), at = t.search(/::[\w-]+(\([^)]*\))?$/);
    return at < 0 ? t + test : t.slice(0, at) + test + t.slice(at);
  }).join(', ');
}

function resolveNested(sel: string, parent: string): string {
  const parts = splitTopLevelCommas(sel);
  const p = splitTopLevelCommas(parent).length > 1 ? `:is(${parent})` : parent;
  return parts.map(s => {
    s = s.trim();
    if (s.includes('&')) return s.replace(/&/g, p);
    if (/^[>+~]/.test(s)) return `${p} ${s}`;
    return `${p} ${s}`;
  }).join(', ');
}

export function splitTopLevelCommas(s: string): string[] {
  const out: string[] = [];
  let depth = 0, start = 0, q = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '\\') i++; else if (c === q) q = ''; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}

function parseDecls(cssText: string): Decl[] {
  return splitDeclarations(cssText).map(([name, value, important]) => ({ name, value, important }));
}

/** Rules from all document stylesheets (in order). */
export function collectDocumentSheets(): SheetData {
  const c = new Collector(0);
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try { rules = sheet.cssRules; } catch { continue; } // of another site, and not readable
    if (sheet.media && sheet.media.mediaText && sheet.media.mediaText !== 'all') {
      c.walk(rules, '', [sheet.media.mediaText], null);
    } else c.walk(rules, '', [], null);
  }
  return { rules: c.rules, keyframes: c.keyframes, props: c.props };
}

const parsedStyleCache = new Map<string, CSSStyleSheet | null>();
function parseSheetText(text: string): CSSStyleSheet | null {
  let s = parsedStyleCache.get(text);
  if (s !== undefined) return s;
  try { s = new CSSStyleSheet(); s.replaceSync(text); } catch { s = null; }
  parsedStyleCache.set(text, s);
  return s;
}

/** Rules for <style> elements in the virtual tree, ordered after the document's. */
export function collectInlineSheets(texts: string[], startOrder: number, base: SheetData): SheetData {
  const c = new Collector(startOrder);
  for (const t of texts) {
    const s = parseSheetText(t);
    if (s) c.walk(s.cssRules, '', [], null);
  }
  // keyframes/props from inline sheets are merged with document ones
  const keyframes = new Map(base.keyframes); for (const [k, v] of c.keyframes) keyframes.set(k, v);
  const props = new Map(base.props); for (const [k, v] of c.props) props.set(k, v);
  return { rules: c.rules, keyframes, props };
}
