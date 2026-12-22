import * as React from "react";
var options = {};
var domOnly = typeof globalThis === "object" && globalThis.__recanvasDom === true;
var decided = null;
function configure(o) {
  if (decided) {
    console.warn("recanvas: configure() was called after the first root was created and has no effect.");
    return;
  }
  Object.assign(options, o);
}
var missing;
function missingFeature() {
  if (missing !== void 0) return missing;
  return missing = check();
}
function check() {
  if (typeof window === "undefined" || typeof document === "undefined") return "no document";
  if (!/^19\./.test(React.version)) return `React ${React.version} (19 is needed)`;
  if (typeof OffscreenCanvas === "undefined") return "OffscreenCanvas";
  if (typeof MutationObserver === "undefined" || typeof Path2D === "undefined" || typeof DOMMatrix === "undefined") return "canvas APIs";
  if (typeof Element.prototype.attachShadow !== "function") return "shadow DOM";
  try {
    const x = new OffscreenCanvas(1, 1).getContext("2d");
    if (!x) return "a 2D context for OffscreenCanvas";
    if (!("letterSpacing" in x) || !("roundRect" in x)) return "canvas text and drawing APIs";
    if (!(x.measureText("x").fontBoundingBoxAscent > 0)) return "font metrics in canvas";
  } catch {
    return "OffscreenCanvas";
  }
  return null;
}
function rightToLeft() {
  return [document.documentElement, document.body].some((e) => e && getComputedStyle(e).direction === "rtl");
}
function supportsCanvas() {
  return missingFeature() === null;
}
var known = (v) => v === "canvas" || v === "dom" || v === "auto" ? v : null;
function chooseRenderer() {
  if (decided) return decided;
  let want = null;
  try {
    if (options.urlParam) {
      want = known(new URLSearchParams(location.search).get(options.urlParam));
      if (want && options.storageKey) localStorage.setItem(options.storageKey, want);
    }
    if (!want && options.storageKey) want = known(localStorage.getItem(options.storageKey));
  } catch {
  }
  if (!want) want = known(typeof options.renderer === "function" ? options.renderer() : options.renderer) ?? "auto";
  if (want === "dom" || domOnly) return decided = "dom";
  const lacks = missingFeature() ?? (rightToLeft() ? "support for right-to-left pages" : null);
  if (lacks) fellBack(`missing ${lacks}`);
  return decided = lacks ? "dom" : "canvas";
}
function fellBack(reason) {
  decided = "dom";
  if (options.onFallback) options.onFallback(reason);
  else console.warn(`recanvas: rendering to the DOM instead (${reason}).`);
}
function currentRenderer() {
  return decided;
}

var drawn = { is: null };
var undo = [];
if (!domOnly && typeof Node === "function" && typeof Element === "function") {
  for (const P of [EventTarget.prototype, Node.prototype, Element.prototype, HTMLElement.prototype]) for (const k of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, k);
    if (!d?.configurable || k === "constructor" || k === "addEventListener" || k === "removeEventListener" || !d.get && typeof d.value !== "function") continue;
    const n = { ...d };
    if (d.get) {
      const get = d.get, set = d.set;
      n.get = function() {
        return drawn.is?.(this) ? this[k] ?? null : get.call(this);
      };
      if (set) n.set = function(v) {
        if (drawn.is?.(this)) this[k] = v;
        else set.call(this, v);
      };
    } else {
      const f = d.value;
      n.value = function(...a) {
        return drawn.is?.(this) ? this[k](...a) : f.apply(this, a);
      };
    }
    Object.defineProperty(P, k, n);
    undo.push(() => {
      const now = Object.getOwnPropertyDescriptor(P, k);
      if (now && (now.get ?? now.value) === (n.get ?? n.value)) Object.defineProperty(P, k, d);
    });
  }
}
function restoreAccessors() {
  for (const f of undo.splice(0)) f();
}

var VIRTUAL_TYPES = /* @__PURE__ */ new Set([
  "pointerdown",
  "pointerup",
  "pointermove",
  "pointercancel",
  "pointerover",
  "pointerout",
  "pointerenter",
  "pointerleave",
  "gotpointercapture",
  "lostpointercapture",
  "mousedown",
  "mouseup",
  "mousemove",
  "mouseover",
  "mouseout",
  "mouseenter",
  "mouseleave",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
  "touchstart",
  "touchmove",
  "touchend",
  "touchcancel",
  "keydown",
  "keyup",
  "keypress",
  "input",
  "beforeinput",
  "change",
  "submit",
  "reset",
  "invalid",
  "select",
  "selectstart",
  "focusin",
  "focusout",
  "wheel",
  "paste",
  "copy",
  "cut",
  "compositionstart",
  "compositionupdate",
  "compositionend",
  "dragstart",
  "drag",
  "dragend",
  "dragenter",
  "dragover",
  "dragleave",
  "drop",
  "toggle",
  "beforetoggle",
  "cancel",
  "animationstart",
  "animationend",
  "animationiteration",
  "animationcancel",
  "transitionrun",
  "transitionstart",
  "transitionend",
  "transitioncancel"
]);
var DUAL_TYPES = /* @__PURE__ */ new Set(["focus", "blur", "scroll", "load", "error", "close"]);
var registry = /* @__PURE__ */ new Map();
var has = typeof window !== "undefined" && typeof EventTarget === "function";
var add;
var remove;
var mode = "undecided";
var twinHook = { of: null };
var isRoot = (t) => t === window || t === document || t === document.documentElement;
var captureOf = (o) => typeof o === "boolean" ? o : !!o?.capture;
function note(t, type, fn, opts) {
  const capture = captureOf(opts), list = registry.get(t) ?? [];
  if (list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) return;
  list.push({ type, fn, capture, once: typeof opts === "object" && !!opts?.once, passive: typeof opts === "object" && !!opts?.passive });
  registry.set(t, list);
  const signal = typeof opts === "object" ? opts?.signal : void 0;
  signal?.addEventListener("abort", () => forget(t, type, fn, capture));
}
function forget(t, type, fn, capture) {
  const list = registry.get(t);
  const i = list ? list.findIndex((l) => l.type === type && l.fn === fn && l.capture === capture) : -1;
  if (i >= 0) list.splice(i, 1);
}
var held = (type, capture) => VIRTUAL_TYPES.has(type) || capture && DUAL_TYPES.has(type);
function patchedAdd(type, fn, opts) {
  const t = this ?? window;
  if (drawn.is?.(t)) {
    t.addEventListener(type, fn, opts);
    return;
  }
  if (fn && mode !== "dom") {
    if (isRoot(t)) {
      if (held(type, captureOf(opts))) {
        note(t, type, fn, opts);
        if (mode === "canvas" && VIRTUAL_TYPES.has(type)) return;
      }
    } else if (t === document.body && mode === "undecided") note(t, type, fn, opts);
    else if (mode === "canvas") twinHook.of?.(t)?.addEventListener(type, fn, opts);
  }
  add.call(t, type, fn, opts);
}
function patchedRemove(type, fn, opts) {
  const t = this ?? window;
  if (drawn.is?.(t)) {
    t.removeEventListener(type, fn, opts);
    return;
  }
  if (fn && mode !== "dom") {
    if (isRoot(t) || t === document.body) forget(t, type, fn, captureOf(opts));
    if (mode === "canvas") twinHook.of?.(t)?.removeEventListener(type, fn, opts);
  }
  remove.call(t, type, fn, opts);
}
if (has && !domOnly) {
  const P = EventTarget.prototype;
  add = P.addEventListener;
  remove = P.removeEventListener;
  P.addEventListener = patchedAdd;
  P.removeEventListener = patchedRemove;
}
function holdListeners() {
  if (mode !== "undecided") return;
  mode = "canvas";
  for (const [t, list] of registry) {
    if (!isRoot(t)) continue;
    for (const l of list) if (VIRTUAL_TYPES.has(l.type)) remove.call(t, l.type, l.fn, { capture: l.capture });
  }
}
function releaseListeners() {
  if (mode !== "undecided") return;
  mode = "dom";
  registry.clear();
  if (EventTarget.prototype.addEventListener === patchedAdd) EventTarget.prototype.addEventListener = add;
  if (EventTarget.prototype.removeEventListener === patchedRemove) EventTarget.prototype.removeEventListener = remove;
}
function nativeAdd(t, type, fn, opts) {
  add.call(t, type, fn, opts);
}
export {
  DUAL_TYPES,
  VIRTUAL_TYPES,
  chooseRenderer,
  configure,
  currentRenderer,
  domOnly,
  drawn,
  fellBack,
  holdListeners,
  missingFeature,
  nativeAdd,
  options,
  registry,
  releaseListeners,
  restoreAccessors,
  supportsCanvas,
  twinHook
};
