// The accessibility copy: a hidden tree of real elements with the roles, names, states and text of the drawn page, which
// screen readers and other assistive technology read in place of the canvas. It is made when the page is idle and kept up
// to date node by node, so that live regions announce their changes. Focus follows the drawn page, and what assistive
// technology does to a copy (press, focus, change a value) is done to the drawn element it stands for.

import { cdoc, CElement, CNode, CText, ELEMENT_NODE, TEXT_NODE, mirrorHooks, topLayer } from './dom';
import { isTextField } from './css/selector';
import type { Engine } from './engine';
import type { Input } from './events';
import { nativeAdd } from '../runtime/listeners';
import { originOf, realActive, viewRoot } from './host';

/** Elements with nothing to read. (Frames and media are not copied: they would load twice.) */
const SKIP = new Set(['script', 'style', 'link', 'meta', 'title', 'base', 'template', 'noscript', 'source', 'track', 'param', 'canvas', 'video', 'audio', 'iframe', 'object', 'embed', 'head', 'wbr']);
/** Attributes with a meaning for assistive technology, besides `role` and `aria-*`. */
const COPY = new Set(['id', 'title', 'lang', 'dir', 'for', 'href', 'type', 'placeholder', 'disabled', 'readonly', 'required', 'min', 'max', 'step', 'low', 'high', 'optimum', 'value', 'colspan', 'rowspan', 'scope', 'headers', 'abbr', 'span', 'start', 'reversed', 'open', 'datetime', 'label', 'multiple', 'size', 'name', 'inert', 'hidden']);
const INLINE = new Set(['span', 'a', 'b', 'i', 'em', 'strong', 'small', 'label', 'code', 'abbr', 'time', 'cite', 'q', 'u', 's', 'sub', 'sup', 'mark', 'kbd', 'svg', 'img', 'button', 'output', 'data']);
const ATTRS = 1, KIDS = 2, TEXT = 4;
const SLICE = 6;

export class Mirror {
  private root = document.createElement('div');
  private copies = new WeakMap<CNode, Node>();
  private drawn = new WeakMap<Node, CNode>();
  private dirty = new Map<CNode, number>();
  private timer = 0;
  private idle = 0;
  private moving = false;
  private inerted: HTMLElement[] = [];
  private modal: CElement | null = null;
  private eng: Engine;
  private input: Input;

  constructor(eng: Engine, input: Input) {
    this.eng = eng; this.input = input;
    // (nothing in it can change the size of the page or be hit by a pointer)
    this.root.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);contain:strict;white-space:nowrap;pointer-events:none';
    this.root.setAttribute('part', 'accessibility');
    viewRoot().append(this.root);
    this.link(cdoc.body, this.root);
    mirrorHooks.mark = (n, what) => this.mark(n, what);
    this.mark(cdoc.body, KIDS);
    nativeAdd(this.root, 'focusin', e => { if (!this.moving) this.focused(e); });
    for (const t of ['input', 'change']) nativeAdd(this.root, t, e => this.changed(e));
    nativeAdd(this.root, 'submit', e => e.preventDefault());
  }

  private link(v: CNode, n: Node) { this.copies.set(v, n); this.drawn.set(n, v); }

  // ---------------- keeping up ----------------
  mark(n: CNode, what: number) {
    const had = this.dirty.get(n) ?? 0;
    // (what has no copy yet is copied whole, with its parent)
    if (!had && !this.copies.has(n)) return;
    if ((had & what) !== what) this.dirty.set(n, had | what);
    this.soon(120);
  }
  /** Focus moved: assistive technology has to hear about it promptly. */
  focusMoved() { if (this.timer) { clearTimeout(this.timer); this.timer = 0; } this.soon(20, true); }
  private urgent = false;
  private soon(ms: number, urgent = false) {
    this.urgent ||= urgent;
    if (this.timer || (this.idle && !urgent)) return;
    this.timer = setTimeout(() => {
      this.timer = 0;
      if (this.urgent || typeof requestIdleCallback !== 'function') this.run(null);
      else this.idle ||= requestIdleCallback(d => { this.idle = 0; this.run(d); }, { timeout: 1000 });
    }, ms) as unknown as number;
  }
  private run(d: IdleDeadline | null) {
    this.urgent = false;
    const end = performance.now() + (d && !d.didTimeout ? Math.min(SLICE, d.timeRemaining()) : SLICE);
    for (const [n, what] of this.dirty) {
      this.dirty.delete(n);
      const c = this.copies.get(n);
      if (c && n.isConnected) {
        if (what & TEXT) { const t = (n as CText).data; if ((c as Text).data !== t) (c as Text).data = t; }
        if (what & ATTRS && n !== cdoc.body) this.attrs(n as CElement, c as HTMLElement);
        if (what & KIDS) this.children(n as CElement, c as HTMLElement);
      }
      if (performance.now() > end) break;
    }
    if (this.dirty.size) this.soon(d ? 0 : 16);
    this.modality();
    this.syncFocus();
  }

  private children(v: CElement, c: HTMLElement) {
    if (v.localName === 'textarea' || v.isSvg) return;
    let at: Node | null = c.firstChild;
    for (const k of v.childNodes) {
      let m = this.copies.get(k) ?? null;
      if (!m) { m = this.copy(k); if (!m) continue; this.link(k, m); }
      if (m === at) at = at.nextSibling; else c.insertBefore(m, at);
    }
    while (at) { const next: Node | null = at.nextSibling; (at as ChildNode).remove(); at = next; }
  }
  private copy(k: CNode): Node | null {
    if (k.nodeType === TEXT_NODE) return document.createTextNode((k as CText).data);
    if (k.nodeType !== ELEMENT_NODE) return null;
    const el = k as CElement, tag = el.localName;
    if (SKIP.has(tag) || (tag === 'input' && el.type === 'hidden')) return null;
    const picture = tag === 'img' || (tag === 'svg');
    // (custom elements are not to run a second time)
    const c = document.createElement(picture || tag === 'body' ? 'span' : tag.includes('-') || el.isSvg ? 'div' : tag);
    this.attrs(el, c);
    if (!picture && el.childNodes.length) this.dirty.set(el, KIDS);
    return c;
  }

  private attrs(el: CElement, c: HTMLElement) {
    const tag = el.localName, want = new Map<string, string>();
    for (const [k, v] of el.attrs) {
      if (k === 'role' || k.startsWith('aria-')) want.set(k, v);
      else if (COPY.has(k) && !(k === 'value' && (tag === 'input' || tag === 'button'))) want.set(k, v);
    }
    if (tag === 'img' || tag === 'svg') {
      for (const k of ['href', 'type', 'name', 'value']) want.delete(k);
      const name = tag === 'img' ? el.getAttribute('alt') : el.querySelector('title')?.textContent;
      if (tag === 'img' ? name !== '' : name || want.has('role') || want.has('aria-label') || want.has('aria-labelledby')) { if (!want.has('role')) want.set('role', 'img'); }
      if (name && !want.has('aria-label')) want.set('aria-label', name);
      if (tag === 'svg' && !want.has('role')) { const t = el.querySelectorAll('text').map(x => x.textContent).join(' '); if (c.textContent !== t) c.textContent = t; }
    }
    // the Tab key is handled by the drawn page; the copies only have to be focusable
    if (el.hasAttribute('tabindex') || /^(a|button|input|select|textarea|summary)$/.test(tag)) want.set('tabindex', '-1');
    if (el._topLayer === 'modal') want.set('aria-modal', 'true');
    // the text input that takes the keystrokes stands for the focused field
    if (el === this.input.proxyFor) want.set('aria-hidden', 'true');
    for (const a of [...c.attributes]) if (!want.has(a.name) && a.name !== 'style') c.removeAttribute(a.name);
    for (const [k, v] of want) if (c.getAttribute(k) !== v) try { c.setAttribute(k, v); } catch { /* a name only the drawn tree allows */ }
    const cs = el.computed, shown = cs?.display ?? '';
    // (words in separate blocks are separate words)
    const d = tag === 'option' || tag === 'optgroup' ? '' : shown === 'none' ? 'none' : INLINE.has(tag) && shown && !/^(inline|contents|ruby)/.test(shown) ? 'block' : INLINE.has(tag) && /^inline-/.test(shown) ? 'inline-block' : '', vis = !cs || cs.visibility === (el.parentNode?.computed?.visibility ?? 'visible') ? '' : cs.visibility;
    if (c.style.display !== d) c.style.display = d;
    if (c.style.visibility !== vis) c.style.visibility = vis;
    if (c instanceof HTMLInputElement) {
      if (/^(checkbox|radio)$/.test(c.type)) { if (c.checked !== !!el.checked) c.checked = !!el.checked; if (c.indeterminate !== !!el.indeterminate) c.indeterminate = !!el.indeterminate; }
      else if (c.type !== 'file') { const v = c.type === 'password' ? '•'.repeat(el.value.length) : el.value; if (c.value !== v) c.value = v; }
    } else if (c instanceof HTMLTextAreaElement) { if (c.value !== el.value) c.value = el.value; }
    else if (c instanceof HTMLOptionElement) { if (c.selected !== !!el.selected) c.selected = !!el.selected; }
    else if (c instanceof HTMLSelectElement) { for (const o of el.options) { const m = this.copies.get(o) as HTMLOptionElement | undefined; if (m && m.selected !== !!o.selected) m.selected = !!o.selected; } }
  }

  /** While a modal dialog is open, the rest of the page is not there. */
  private modality() {
    const m = [...topLayer].reverse().find(t => t._topLayer === 'modal') ?? null, c = m && this.copies.get(m);
    if (m === this.modal && (!m || c)) return;
    for (const x of this.inerted) x.inert = false;
    this.inerted = [];
    this.modal = c ? m : null;
    for (let n: Node | null | undefined = c; n && n !== this.root; n = n.parentNode) for (const s of n.parentNode!.children) if (s !== n && !(s as HTMLElement).inert) { (s as HTMLElement).inert = true; this.inerted.push(s as HTMLElement); }
  }

  // ---------------- focus ----------------
  private syncFocus() {
    const f = this.eng.focusEl, a = realActive(), ours = !!a && this.root.contains(a);
    if (f && isTextField(f)) return;
    const c = f && this.copies.get(f) as HTMLElement | undefined;
    if (f && !c) { this.wantFocus(f); return; }
    if (c === a || (!c && !ours)) return;
    // (another part of the page has the focus)
    if (c && a && a !== document.body && !ours && a !== this.input.proxy) return;
    this.moving = true;
    try { if (c) c.focus({ preventScroll: true }); else (a as HTMLElement).blur(); } finally { this.moving = false; }
  }
  /** The focused element has no copy yet: make those on the way to it first. */
  private wantFocus(f: CElement) {
    const path: CElement[] = [];
    for (let p = f.parentNode; p; p = p.parentNode) { path.push(p); if (this.copies.has(p)) break; }
    if (!path.length || !this.copies.has(path[path.length - 1])) return;
    for (const p of path.reverse()) { const c = this.copies.get(p); if (!c) return; this.dirty.delete(p); this.children(p, c as HTMLElement); }
    if (this.copies.has(f)) this.syncFocus();
  }

  // ---------------- what assistive technology does ----------------
  /** The drawn element an event on a copy is meant for. */
  target(e: Event): CElement | null {
    const o = originOf(e) as Node | null;
    if (!o || o === this.root || !this.root.contains(o)) return null;
    for (let n: Node | null = o; n && n !== this.root; n = n.parentNode) { const v = this.drawn.get(n); if (v?.nodeType === ELEMENT_NODE) return v as CElement; }
    return null;
  }
  private focused(e: Event) {
    const el = this.target(e);
    if (el && el !== this.eng.focusEl && this.eng.isFocusable(el)) el.focus();
  }
  private changed(e: Event) {
    const el = this.target(e), c = originOf(e);
    e.stopPropagation();
    if (!el || !(c instanceof HTMLInputElement || c instanceof HTMLSelectElement || c instanceof HTMLTextAreaElement)) return;
    if (c instanceof HTMLInputElement && /^(checkbox|radio|file)$/.test(c.type)) return;
    if (el.value !== c.value) this.input.setByUser(el, c.value);
  }

  // ---------------- the field being typed in ----------------
  /** Give the text input that takes the keystrokes the role, name and states of the drawn field. */
  describe(p: HTMLElement, el: CElement) {
    (this.copies.get(el) as HTMLElement | undefined)?.setAttribute('aria-hidden', 'true');
    for (const a of [...p.attributes]) if (a.name === 'role' || a.name.startsWith('aria-')) p.removeAttribute(a.name);
    for (const [k, v] of el.attrs) if (k === 'role' || k.startsWith('aria-')) p.setAttribute(k, v);
    if (!p.hasAttribute('role') && (el.type === 'search' || el.type === 'number')) p.setAttribute('role', el.type === 'search' ? 'searchbox' : 'spinbutton');
    if (el.type === 'number' && el.value) p.setAttribute('aria-valuenow', el.value);
    if (!p.hasAttribute('aria-label') && !p.hasAttribute('aria-labelledby')) {
      const labels = [...(el.labels ?? [])].map(l => l.textContent?.trim()).filter(Boolean).join(' ');
      const name = labels || el.getAttribute('title') || el.getAttribute('placeholder');
      if (name) p.setAttribute('aria-label', name);
    }
    if (el.localName !== 'textarea') p.setAttribute('aria-multiline', 'false');
    if (el.hasAttribute('required')) p.setAttribute('aria-required', 'true');
    if (el.hasAttribute('readonly')) p.setAttribute('aria-readonly', 'true');
    const ph = el.getAttribute('placeholder'); if (ph) p.setAttribute('aria-placeholder', ph);
  }
}
