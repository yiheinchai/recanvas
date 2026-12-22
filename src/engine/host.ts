// The element that holds what the engine puts in the page: its canvases, the element that gives the page its height, the
// text input that takes keystrokes and the accessibility copy. A shadow root keeps the app's style sheets away from
// them. It sits before <body>, so positioned elements that other scripts add to the body show above the drawn page.

let view: { host: HTMLElement; root: ShadowRoot } | null = null;
export const VIEW_TAG = 'recanvas-view';

export function viewRoot(): ShadowRoot {
  if (view) return view.root;
  const host = document.createElement(VIEW_TAG);
  host.style.cssText = 'all:initial!important;display:block!important;position:absolute!important;left:0!important;top:0!important;width:0!important;height:0!important;overflow:visible!important;z-index:0!important';
  const root = host.attachShadow({ mode: 'open' });
  const base = document.createElement('style');
  base.textContent = 'canvas,div{box-sizing:content-box;margin:0;padding:0;border:0}';
  root.appendChild(base);
  document.documentElement.insertBefore(host, document.body);
  view = { host, root };
  return root;
}
export const viewHost = () => view?.host ?? null;

/** The real element an event happened on, looking into the view's shadow root. */
export function originOf(e: Event): EventTarget | null { return e.composedPath()[0] ?? e.target; }
/** The focused element, looking into the view's shadow root. */
const active = typeof Document !== 'undefined' ? Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')?.get : undefined;
export function realActive(): Element | null {
  const a = active?.call(document) as Element | null ?? null;
  return a && view && a === view.host ? view.root.activeElement : a;
}
