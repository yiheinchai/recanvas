// Form behaviour the browser gives real form controls: which controls a form has, constraint validation, reset and
// FormData.

import { CElement, cdoc, cssEscape, getHost } from './dom';

const LISTED = /^(button|fieldset|input|object|output|select|textarea)$/;

export function formOf(el: CElement): CElement | null {
  const id = el.getAttribute('form');
  if (id != null) { const f = cdoc.getElementById(id); return f?.localName === 'form' ? f : null; }
  return el.closest('form');
}
/** `form.elements`: in tree order, also by name or id. */
export function elementsOf(form: CElement): CElement[] {
  const sel = 'button,fieldset,input,object,output,select,textarea';
  const id = form.id;
  let list = form.querySelectorAll(sel).filter(e => formOf(e) === form && e.type !== 'image');
  if (id) {
    const far = cdoc.querySelectorAll(`[form="${cssEscape(id)}"]`).filter(e => LISTED.test(e.localName) && !form.contains(e) && formOf(e) === form);
    if (far.length) list = [...list, ...far].sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1));
  }
  if (form.localName === 'fieldset') list = form.querySelectorAll(sel).slice();
  const named = (k: string): unknown => { const m = list.filter(e => e.id === k || e.name === k); return m.length > 1 ? radios(m) : m[0] ?? null; };
  return new Proxy(list, {
    get(t, k, r) {
      if (k === 'namedItem') return named;
      if (k === 'item') return (i: number) => t[i] ?? null;
      if (typeof k === 'string' && !(k in t)) return named(k) ?? undefined;
      return Reflect.get(t, k, r);
    },
  });
}
/** A RadioNodeList. */
function radios(m: CElement[]) {
  const list = m.slice();
  return Object.defineProperty(list, 'value', { get: () => list.find(r => r.checked)?.value ?? '', set: (v: string) => { const r = list.find(x => x.value === v); if (r) r.checked = true; } });
}

/** As :disabled: its own attribute, or a disabled fieldset around it (except inside that one's first legend). */
export function isDisabled(el: CElement): boolean {
  if (!/^(button|input|select|textarea|fieldset|optgroup|option)$/.test(el.localName)) return false;
  if (el.hasAttribute('disabled')) return true;
  if (el.localName === 'option') return el.parentNode?.localName === 'optgroup' && el.parentNode.hasAttribute('disabled');
  for (let f = el.parentNode?.closest?.('fieldset[disabled]') ?? null; f; f = f.parentNode?.closest?.('fieldset[disabled]') ?? null) {
    const legend = f.children.find(c => c.localName === 'legend');
    if (!legend?.contains(el)) return true;
  }
  return false;
}

// ---------------- constraint validation ----------------
export interface Validity { valueMissing: boolean; typeMismatch: boolean; patternMismatch: boolean; tooLong: boolean; tooShort: boolean; rangeUnderflow: boolean; rangeOverflow: boolean; stepMismatch: boolean; badInput: boolean; customError: boolean; valid: boolean }
const EMAIL = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const TEXTUAL = /^(text|search|url|tel|email|password)$/;
const DATED = /^(date|month|week|time|datetime-local)$/;

export function willValidate(el: CElement): boolean {
  if (!/^(button|input|select|textarea)$/.test(el.localName) || isDisabled(el) || el.closest('datalist')) return false;
  if (el.localName === 'button') return el.type === 'submit';
  if (el.localName === 'input' && /^(hidden|button|reset|image)$/.test(el.type)) return false;
  return !(el.readOnly && el.localName !== 'select');
}
const numOf = (v: string, type: string): number => {
  if (type === 'number' || type === 'range') return /^-?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v) ? parseFloat(v) : NaN;
  if (type === 'time') { const m = /^(\d\d):(\d\d)(?::(\d\d(?:\.\d+)?))?$/.exec(v); return m ? (+m[1] * 3600 + +m[2] * 60 + +(m[3] ?? 0)) * 1000 : NaN; }
  if (type === 'date' || type === 'datetime-local') return Date.parse(type === 'date' ? v : `${v}Z`);
  if (type === 'month') { const m = /^(\d{4,})-(\d\d)$/.exec(v); return m ? (+m[1] - 1970) * 12 + +m[2] - 1 : NaN; }
  return NaN;
};
export const valueAsNumber = (el: CElement) => numOf(el.value, el.type);

type Custom = CElement & { _custom?: string; _dirty?: boolean };
export function validityOf(el: CElement): Validity {
  const r: Validity = { valueMissing: false, typeMismatch: false, patternMismatch: false, tooLong: false, tooShort: false, rangeUnderflow: false, rangeOverflow: false, stepMismatch: false, badInput: false, customError: !!(el as Custom)._custom, valid: true };
  const v = el.value, t = el.localName === 'input' ? el.type : el.localName, dirty = (el as Custom)._dirty;
  if (el.hasAttribute('required')) {
    if (t === 'checkbox') r.valueMissing = !el.checked;
    else if (t === 'radio') { const scope = formOf(el) ?? cdoc.documentElement; r.valueMissing = !scope.querySelectorAll('input[type="radio"]').some(x => x.name === el.name && x.checked); }
    else r.valueMissing = v === '';
  }
  if (v !== '' && el.localName !== 'select' && el.localName !== 'button') {
    if (t === 'email') r.typeMismatch = !(el.multiple ? v.split(',').map(s => s.trim()) : [v]).every(s => EMAIL.test(s));
    if (t === 'url') { try { void new URL(v); } catch { r.typeMismatch = true; } }
    const pat = el.getAttribute('pattern');
    if (pat && TEXTUAL.test(t)) { try { r.patternMismatch = !new RegExp(`^(?:${pat})$`, 'v').test(v); } catch { /* an invalid pattern is ignored */ } }
    if (dirty && (TEXTUAL.test(t) || t === 'textarea')) {
      const min = parseInt(el.getAttribute('minlength') ?? '', 10), max = parseInt(el.getAttribute('maxlength') ?? '', 10);
      r.tooShort = min > 0 && v.length < min; r.tooLong = max >= 0 && v.length > max;
    }
    if (t === 'number' || t === 'range' || DATED.test(t)) {
      const n = numOf(v, t), min = numOf(el.getAttribute('min') ?? '', t), max = numOf(el.getAttribute('max') ?? '', t);
      if (Number.isNaN(n)) r.badInput = t !== 'week';
      r.rangeUnderflow = n < min; r.rangeOverflow = n > max;
      const st = el.getAttribute('step');
      if (t === 'number' && st !== 'any') {
        const step = parseFloat(st ?? '') > 0 ? parseFloat(st!) : 1, base = Number.isNaN(min) ? numOf(el.getAttribute('value') ?? '', t) || 0 : min;
        const k = (n - base) / step;
        r.stepMismatch = Math.abs(k - Math.round(k)) > 1e-7 * Math.max(1, Math.abs(k));
      }
    }
  }
  r.valid = !(r.valueMissing || r.typeMismatch || r.patternMismatch || r.tooLong || r.tooShort || r.rangeUnderflow || r.rangeOverflow || r.stepMismatch || r.badInput || r.customError);
  return r;
}
export function isValid(el: CElement): boolean {
  if (el.localName === 'form' || el.localName === 'fieldset') return el.querySelectorAll('input,select,textarea').every(isValid);
  return !willValidate(el) || validityOf(el).valid;
}
export function messageOf(el: CElement): string {
  if (!willValidate(el)) return '';
  const r = validityOf(el);
  if (r.valid) return '';
  if (r.customError) return (el as Custom)._custom!;
  if (r.valueMissing) return el.type === 'checkbox' && el.localName === 'input' ? 'Please tick this box if you want to proceed.' : el.type === 'radio' ? 'Please select one of these options.' : el.localName === 'select' ? 'Please select an item in the list.' : 'Please fill in this field.';
  if (r.badInput) return 'Please enter a number.';
  if (r.typeMismatch) return el.type === 'email' ? `Please include an '@' in the email address, and a domain after it.` : 'Please enter a URL.';
  if (r.patternMismatch) return `Please match the requested format.${el.title ? `\n${el.title}` : ''}`;
  if (r.tooShort) return `Please lengthen this text to ${el.getAttribute('minlength')} characters or more.`;
  if (r.tooLong) return `Please shorten this text to ${el.getAttribute('maxlength')} characters or less.`;
  if (r.rangeUnderflow) return `Value must be ${el.getAttribute('min')} or later.`.replace('later', DATED.test(el.type) ? 'later' : 'more');
  if (r.rangeOverflow) return `Value must be ${el.getAttribute('max')} or ${DATED.test(el.type) ? 'earlier' : 'less'}.`;
  return 'Please enter a valid value.';
}
export function setCustom(el: CElement, m: string) { (el as Custom)._custom = m || undefined; getHost()?.invalidateForm(el); }

/** Fire `invalid` at what fails; those whose event was not cancelled. */
export function failing(el: CElement): CElement[] {
  const list = el.localName === 'form' ? elementsOf(el).slice() : [el];
  return list.filter(c => willValidate(c) && !validityOf(c).valid).filter(c => { const e = new Event('invalid', { cancelable: true }); return c.dispatchEvent(e); });
}
export function checkAll(el: CElement): boolean {
  const list = el.localName === 'form' ? elementsOf(el).slice() : [el];
  const bad = list.filter(c => willValidate(c) && !validityOf(c).valid);
  for (const c of bad) c.dispatchEvent(new Event('invalid', { cancelable: true }));
  return !bad.length;
}

// ---------------- reset ----------------
export function resetControls(form: CElement) {
  for (const e of elementsOf(form).slice()) {
    (e as Custom)._dirty = false;
    if (e.localName === 'input') {
      if (e.type === 'checkbox' || e.type === 'radio') e.checked = !!((e.props.defaultChecked as boolean | undefined) ?? e.hasAttribute('checked'));
      else e.value = e.getAttribute('value') ?? '';
    } else if (e.localName === 'textarea') e.value = e.defaultValue;
    else if (e.localName === 'select') {
      const d = e.props.defaultValue;
      const want = Array.isArray(d) ? d.map(String) : d != null ? [String(d)] : null;
      for (const o of e.options) o._selected = want ? want.includes(o.value) : o.hasAttribute('selected');
      getHost()?.invalidateLayout(e);
    }
  }
}

// ---------------- FormData ----------------
export function formDataOf(form: CElement, submitter: CElement | null | undefined, d: FormData) {
  for (const e of elementsOf(form).slice()) {
    if (isDisabled(e) || e.localName === 'fieldset' || e.localName === 'output' || e.localName === 'object') continue;
    const n = e.name;
    if (!n) continue;
    if (e.localName === 'button' || (e.localName === 'input' && /^(submit|button|reset|image)$/.test(e.type))) { if (e === submitter) d.append(n, e.getAttribute('value') ?? ''); continue; }
    if (e.localName === 'select') { for (const o of e.selectedOptions) if (!isDisabled(o)) d.append(n, o.value); continue; }
    if (e.localName === 'input' && (e.type === 'checkbox' || e.type === 'radio')) { if (e.checked) d.append(n, e.value); continue; }
    if (e.localName === 'input' && e.type === 'file') { const fs = e.files; if (fs?.length) for (const f of Array.from(fs)) d.append(n, f); else d.append(n, new File([], '', { type: 'application/octet-stream' })); continue; }
    d.append(n, e.localName === 'textarea' ? e.value.replace(/\r?\n/g, '\r\n') : e.value);
  }
}
