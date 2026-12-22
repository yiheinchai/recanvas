// <title>, <meta>, <link> and async <script> rendered by React components belong in the real document's head, as with
// react-dom. The drawn tree keeps them where they were rendered (they show nothing) and this module mirrors them.

import type { CElement } from './dom';

const tracked = new Map<CElement, { real: HTMLElement; sig: string } | null>();
const order: Record<string, HTMLElement> = {};

export function isHeadTag(type: string, props: Record<string, unknown>): boolean {
  switch (type) {
    case 'title': return true;
    case 'meta': case 'link': return props.itemProp == null;
    case 'script': return !!props.async && !!props.src;
    default: return false;
  }
}
export function trackHeadTag(el: CElement) { tracked.set(el, null); }

/** After a commit: put new ones into the head, update those that changed and take away those that are gone. */
export function syncHead() {
  for (const [el, m] of tracked) {
    if (!el.isConnected) {
      if (!m) continue;
      // (style sheets and scripts stay, as with react-dom: something else may depend on them)
      if (!(el.localName === 'script' || (el.localName === 'link' && el.getAttribute('rel') === 'stylesheet'))) m.real.remove();
      tracked.delete(el);
      continue;
    }
    const sig = JSON.stringify([...el.attrs]) + (el.localName === 'title' ? el.textContent : '');
    if (m?.sig === sig) continue;
    const real = m?.real ?? document.createElement(el.localName);
    for (const a of Array.from(real.attributes)) if (!el.attrs.has(a.name)) real.removeAttribute(a.name);
    for (const [k, v] of el.attrs) if (k !== 'precedence') real.setAttribute(k, v); else real.setAttribute('data-precedence', v);
    if (el.localName === 'title') real.textContent = el.textContent;
    if (!m) insert(real);
    tracked.set(el, { real, sig });
  }
}
function insert(real: HTMLElement) {
  const head = document.head, tag = real.localName;
  if (tag === 'title') { head.insertBefore(real, head.querySelector('title')); return; }
  if (tag === 'link' && real.getAttribute('rel') === 'stylesheet') {
    const href = (real as HTMLLinkElement).href;
    if (Array.from(head.querySelectorAll('link[rel=stylesheet]')).some(l => (l as HTMLLinkElement).href === href)) return;
    // (sheets of the same precedence stay together, in the order the precedences first appeared)
    const p = real.getAttribute('data-precedence') ?? '';
    const last = order[p];
    if (last?.isConnected) last.after(real); else head.appendChild(real);
    order[p] = real;
    return;
  }
  head.appendChild(real);
}
