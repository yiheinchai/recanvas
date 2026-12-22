// Selector dependency analysis: which element changes can alter the style of OTHER elements
// (descendants or following siblings). Lets the engine restyle only the element itself for the
// common case (hover over a button, a class toggle on a leaf) instead of the whole subtree.

import type { CElement } from '../dom';
import type { Rule } from './sheet';
import { matchComplex, type Complex, type Compound } from './selector';

const STATE = new Set(['hover', 'active', 'focus', 'focus-within', 'focus-visible']);

/** Pseudo-classes about the state of form controls (and dialogs), and the attributes they read. */
const FORM = new Set(['checked', 'indeterminate', 'disabled', 'enabled', 'placeholder-shown', 'read-only', 'read-write', 'required', 'optional', 'valid', 'invalid', 'user-valid', 'user-invalid',
  'in-range', 'out-of-range', 'default', 'open', 'modal', 'popover-open']);
const FORM_ATTR = new Set(['checked', 'selected', 'disabled', 'placeholder', 'readonly', 'required', 'open', 'value', 'type', 'min', 'max', 'step', 'minlength', 'maxlength', 'pattern', 'multiple', 'name', 'contenteditable', 'popover', 'form']);

interface Keys { cls: Set<string>; attr: Set<string>; id: Set<string>; form: boolean; all: boolean }
const keys = (): Keys => ({ cls: new Set(), attr: new Set(), id: new Set(), form: false, all: false });
type Kind = 'desc' | 'sib';
/** 0: only the element; 1: its descendants too; 2: its following siblings (restyle the parent's subtree). */
export type Reach = 0 | 1 | 2;

export class SelectorDeps {
  private k: Record<Kind, Keys> = { desc: keys(), sib: keys() };
  private state: Record<Kind, Compound[]> = { desc: [], sib: [] };
  /** :has() makes ancestors depend on descendants: fall back to restyling everything on a related change. */
  private hasKeys = keys();
  private hasState = false;
  /** Some selector reads :has(): child list changes can restyle ancestors. */
  hasAny = false;
  /** Some selector reads the sibling structure of a non-subject element: child list changes restyle whole subtrees. */
  structDeep = false;

  constructor(lists: Rule[][]) {
    for (const list of lists) for (const r of list) this.complex(r.sel, null, false);
  }

  private complex(cx: Complex, outer: Kind | null, inHas: boolean) {
    for (let j = 1; j < cx.combinators.length; j++) if (cx.combinators[j] === '+' || cx.combinators[j] === '~') this.structDeep = true;
    if (outer && cx.combinators.some(c => c === '+' || c === '~')) this.structDeep = true;
    for (let i = 0; i < cx.parts.length; i++) {
      if ((i > 0 || outer) && cx.parts[i].pseudos.some(p => p.kind === 'nth' || (p.kind === 'simple' && STRUCTURAL.has(p.name)))) this.structDeep = true;
      let kind: Kind | null = outer;
      if (i > 0) {
        let sib = false;
        for (let j = 0; j < i; j++) if (cx.combinators[j] === '+' || cx.combinators[j] === '~') sib = true;
        kind = sib || outer === 'sib' ? 'sib' : 'desc';
      }
      this.compound(cx.parts[i], kind, inHas);
    }
  }

  /** Some selector reads whether a control's value is valid (which restyles its form too), or :target. */
  validity = false; target = false;

  private compound(c: Compound, kind: Kind | null, inHas: boolean) {
    let state = false;
    for (const p of c.pseudos) {
      if (p.kind === 'simple' && /valid$/.test(p.name)) this.validity = true;
      if (p.kind === 'simple' && p.name.startsWith('target')) this.target = true;
      if (p.kind === 'simple' && STATE.has(p.name)) state = true;
      if (p.kind === 'list' || (p.kind === 'nth' && p.of)) {
        const list = p.kind === 'list' ? p.list : p.of!;
        const has = inHas || (p.kind === 'list' && p.name === 'has');
        if (has) this.hasAny = true;
        for (const cx of list) {
          if (this.containsState(cx)) state = true;
          this.complex(cx, has ? null : kind, has);
        }
      }
    }
    if (inHas) {
      this.add(this.hasKeys, c);
      if (state) this.hasState = true;
      return;
    }
    if (!kind) return;
    this.add(this.k[kind], c);
    if (state) this.state[kind].push(stripState(c));
  }

  private containsState(cx: Complex): boolean {
    for (const c of cx.parts) for (const p of c.pseudos) {
      if (p.kind === 'simple' && STATE.has(p.name)) return true;
      if (p.kind === 'list' && p.list.some(x => this.containsState(x))) return true;
      if (p.kind === 'nth' && p.of && p.of.some(x => this.containsState(x))) return true;
    }
    return false;
  }

  private add(k: Keys, c: Compound) {
    for (const x of c.classes) k.cls.add(x);
    for (const x of c.ids) k.id.add(x);
    for (const a of c.attrs) k.attr.add(a.name.toLowerCase());
    // pseudo-classes that read attributes or form state we do not track by name
    for (const p of c.pseudos) if (p.kind === 'simple' && !STATE.has(p.name) && !STRUCTURAL.has(p.name)) { if (FORM.has(p.name)) k.form = true; else if (!p.name.startsWith('target')) k.all = true; }
    if (c.pseudos.some(p => p.kind === 'arg')) k.all = true;
  }

  /** How far a hover/active/focus change on `el` reaches. */
  stateReach(el: CElement): Reach {
    if (this.hasState) return 2;
    const m = (list: Compound[]) => list.some(c => matchComplex(el, { parts: [c], combinators: [], spec: 0, pseudoElement: null }));
    if (this.state.sib.length && m(this.state.sib)) return 2;
    if (this.state.desc.length && m(this.state.desc)) return 1;
    return 0;
  }

  /** How far a change to attribute `name` (old → new value) on an element reaches. */
  attrReach(name: string, oldV: string | null, newV: string | null): Reach | 3 {
    if (this.touches(this.hasKeys, name, oldV, newV)) return 3;
    if (this.touches(this.k.sib, name, oldV, newV)) return 2;
    if (this.touches(this.k.desc, name, oldV, newV)) return 1;
    return 0;
  }

  /** How far a change to the state of a form control reaches. */
  formReach(): Reach | 3 { return this.hasKeys.form || this.hasKeys.all ? 3 : this.k.sib.form || this.k.sib.all ? 2 : this.k.desc.form || this.k.desc.all ? 1 : 0; }

  private touches(k: Keys, name: string, oldV: string | null, newV: string | null): boolean {
    if (k.all) return true;
    if (k.attr.has(name) || (k.form && FORM_ATTR.has(name))) return true;
    if (name === 'id') return (oldV != null && k.id.has(oldV)) || (newV != null && k.id.has(newV));
    if (name === 'class') {
      const a = new Set((oldV ?? '').split(/\s+/).filter(Boolean));
      const b = new Set((newV ?? '').split(/\s+/).filter(Boolean));
      for (const x of a) if (!b.has(x) && k.cls.has(x)) return true;
      for (const x of b) if (!a.has(x) && k.cls.has(x)) return true;
      return false;
    }
    return false;
  }
}

const STRUCTURAL = new Set(['first-child', 'last-child', 'only-child', 'first-of-type', 'last-of-type', 'only-of-type', 'root', 'scope', 'empty', 'link', 'any-link', 'visited']);

function stripState(c: Compound): Compound {
  return {
    ...c,
    pseudos: c.pseudos.filter(p => {
      if (p.kind === 'simple') return !STATE.has(p.name);
      // a list that mentions state is dropped (matches more elements: safe)
      if (p.kind === 'list') return !p.list.some(x => x.parts.some(q => q.pseudos.some(r => r.kind === 'simple' && STATE.has(r.name))));
      return true;
    }),
  };
}
