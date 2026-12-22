var browser_default = "// The page side of the Playwright driver (an init script, see playwright.ts).\n// Playwright's own InjectedScript (selector engines, roles, accessible names, text matching and\n// expect matchers) runs in the page against the drawn element tree\n// (window.__recanvas.doc) instead of the DOM, so locators keep exactly Playwright's semantics.\n// The factory placeholder below is replaced by playwright.ts with a function returning a new InjectedScript.\n(() => {\n  const w = window;\n  // captured before page scripts (and page.clock) can replace it\n  const nativeRAF = w.requestAnimationFrame.bind(w);\n  const factory = __PW_INJECTED_FACTORY__;\n  let inj = null;\n  const injected = () => inj || (inj = factory());\n  const vdoc = () => (w.__recanvas ? w.__recanvas.doc : null);\n\n  function nativeActive() {\n    let a = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get.call(document);\n    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;\n    return a;\n  }\n  function withDoc(fn) {\n    const d = vdoc();\n    if (!d) return fn(document);\n    try { w.__recanvas.engine.ensureLayout(); } catch { /* ignore */ }\n    const html = d.documentElement;\n    const prev = html.parentNode;\n    html.parentNode = d;\n    try { return fn(d); } finally { html.parentNode = prev; }\n  }\n\n  function query(selector) {\n    return withDoc(root => {\n      const i = injected();\n      return i.querySelectorAll(i.parseSelector(selector), root);\n    });\n  }\n\n  function strictError(selector, els) {\n    try {\n      return withDoc(() => injected().strictModeViolationError(injected().parseSelector(selector), els).message);\n    } catch {\n      return `strict mode violation: ${selector} resolved to ${els.length} elements`;\n    }\n  }\n\n  /** Single element for an action: { el } | { error } | { wait: reason } */\n  function one(selector, strict = true) {\n    const els = query(selector);\n    if (!els.length) return { wait: 'waiting for element' };\n    if (strict && els.length > 1) return { error: strictError(selector, els) };\n    return { el: els[0] };\n  }\n\n  function rectOf(el) {\n    const r = el.getBoundingClientRect();\n    return { x: r.x, y: r.y, width: r.width, height: r.height };\n  }\n\n  function inViewport(r) {\n    return r.x >= 0 && r.y >= 0 && r.x + r.width <= innerWidth && r.y + r.height <= innerHeight;\n  }\n\n  // Chrome's \"center if needed\", per axis (what Playwright's scroll-into-view asks for): an axis the element is\n  // fully visible along does not scroll, a hidden one centres it and a partly visible one brings the nearest edge in\n  function axisMode(start, size, vsize) {\n    const vis = Math.min(start + size, vsize) - Math.max(start, 0);\n    return vis <= 0 ? 'center' : 'nearest';\n  }\n  function expose(el, r) {\n    el.scrollIntoView({ block: axisMode(r.y, r.height, innerHeight), inline: axisMode(r.x, r.width, innerWidth) });\n  }\n\n  const api = {\n    ready() { return !!w.__recanvas; },\n    frame() { return new Promise(r => nativeRAF(() => r(true))); },\n    count(selector) { return { value: query(selector).length }; },\n\n    async expect(selector, options) {\n      const isArray = options.expression === 'to.have.count' || options.expression.endsWith('.array');\n      let els;\n      try { els = selector ? query(selector) : [vdoc() ? vdoc().documentElement : document.documentElement]; } catch (e) { return { error: String(e && e.message || e) }; }\n      if (!isArray && els.length > 1) return { error: strictError(selector, els) };\n      if (!els.length && !isArray) {\n        const e = options.expression, not = options.isNot;\n        let matches;\n        let missing = false;\n        if (!not && e === 'to.be.hidden') matches = true;\n        else if (not && e === 'to.be.visible') matches = false;\n        else if (!not && e === 'to.be.detached') matches = true;\n        else if (not && e === 'to.be.attached') matches = false;\n        else if (not && e === 'to.be.in.viewport') matches = false;\n        else { matches = not; missing = true; }\n        return { matches, missing, log: '  locator resolved to 0 elements' };\n      }\n      if (options.expression === 'to.be.in.viewport') {\n        const r = rectOf(els[0]);\n        const ix = Math.max(0, Math.min(r.x + r.width, innerWidth) - Math.max(r.x, 0)), iy = Math.max(0, Math.min(r.y + r.height, innerHeight) - Math.max(r.y, 0));\n        const ratio = r.width * r.height > 0 ? (ix * iy) / (r.width * r.height) : 0;\n        return { matches: ratio > 0 && ratio > (options.expectedNumber ?? 0) - 1e-9, received: { value: `viewport ratio ${ratio}` } };\n      }\n      try {\n        // expectSingleElement is async but completes synchronously for everything except viewport ratios (handled above)\n        const pending = withDoc(() => { const i = injected(); return isArray ? i.expectArray(els, options) : i.expectSingleElement(els[0], options); });\n        const core = await pending;\n        return { matches: core.matches, received: core.received === undefined ? undefined : { value: core.received }, log: isArray ? `  locator resolved to ${els.length} element${els.length === 1 ? '' : 's'}` : '  locator resolved to ' + safePreview(els[0]) };\n      } catch (e) { return { error: String(e && e.message || e) }; }\n    },\n\n    /** Point to click for an action, after actionability checks and scrolling into view. */\n    actionPoint(selector, o) {\n      const r1 = one(selector);\n      if (!r1.el) return r1;\n      const el = r1.el;\n      if (!o.force) {\n        const vis = withDoc(() => injected().elementState(el, 'visible'));\n        if (!vis.matches) return { wait: 'element is not visible' };\n        if (o.enabled) {\n          const en = withDoc(() => injected().elementState(el, 'enabled'));\n          if (!en.matches) return { wait: 'element is not enabled' };\n        }\n      }\n      let r = rectOf(el);\n      const pt = () => o.position ? { x: r.x + o.position.x, y: r.y + o.position.y } : { x: r.x + r.width / 2, y: r.y + r.height / 2 };\n      let p = pt();\n      const forced = [null, { block: 'end', inline: 'end' }, { block: 'center', inline: 'center' }, { block: 'start', inline: 'start' }][(o.scroll || 0) % 4];\n      if (forced) {\n        el.scrollIntoView(forced);\n        r = rectOf(el); p = pt();\n      } else if (!inViewport(r) && !(p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight && o.position)) {\n        expose(el, r);\n        r = rectOf(el); p = pt();\n      }\n      if (o.stable) {\n        const key = `${r.x},${r.y},${r.width},${r.height}`;\n        if (w.__recanvasLastRect !== key) { w.__recanvasLastRect = key; return { wait: 'element is not stable' }; }\n      }\n      // clip the point into the viewport like Playwright's quad clipping\n      p.x = Math.max(0, Math.min(innerWidth - 1, p.x)); p.y = Math.max(0, Math.min(innerHeight - 1, p.y));\n      if (!o.force && o.hitTest !== false) {\n        const hit = withDoc(() => injected().expectHitTarget(p, el));\n        if (hit !== 'done') return { wait: `${hit.hitTargetDescription || 'another element'} intercepts pointer events` };\n      }\n      w.__recanvasLastRect = null;\n      return { point: p };\n    },\n\n    state(selector, state, strict = true) {\n      const r = one(selector, strict);\n      if (!r.el) return r;\n      try { return withDoc(() => ({ value: injected().elementState(r.el, state) })); } catch (e) { return { error: String(e && e.message || e) }; }\n    },\n\n    isVisible(selector) {\n      const els = query(selector);\n      if (els.length > 1) return { error: strictError(selector, els) };\n      if (!els.length) return { value: false };\n      return { value: withDoc(() => injected().elementState(els[0], 'visible').matches) };\n    },\n\n    focus(selector) {\n      const r = one(selector);\n      if (!r.el) return r;\n      r.el.focus();\n      return { value: true };\n    },\n    blur(selector) {\n      const r = one(selector);\n      if (!r.el) return r;\n      r.el.blur();\n      return { value: true };\n    },\n\n    /** Focus a text field and select all of it, ready for the keyboard to replace its value. */\n    prepareFill(selector, force) {\n      const r = one(selector);\n      if (!r.el) return r;\n      const el = r.el;\n      if (!force) {\n        const vis = withDoc(() => injected().elementState(el, 'visible'));\n        if (!vis.matches) return { wait: 'element is not visible' };\n        let ed;\n        try { ed = withDoc(() => injected().elementState(el, 'editable')); } catch (e) { return { error: String(e && e.message || e) }; }\n        if (!ed.matches) return { wait: `element is not editable (${ed.received})` };\n      }\n      const target = withDoc(() => injected().retarget(el, 'follow-label')) || el;\n      const ln = target.localName;\n      if (ln !== 'input' && ln !== 'textarea') {\n        if (target.getAttribute && target.getAttribute('contenteditable') != null) { target.focus(); return { value: 'contenteditable' }; }\n        return { error: 'Error: Element is not an <input>, <textarea> or [contenteditable] element' };\n      }\n      const t = (target.getAttribute('type') || 'text').toLowerCase();\n      if (['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image', 'range', 'color'].includes(t)) return { error: `Error: Input of type \"${t}\" cannot be filled` };\n      target.focus();\n      const len = target.value.length;\n      target.setSelectionRange(0, len);\n      try { w.__recanvas.input.syncProxyFromEl(); } catch { /* ignore */ }\n      const proxy = w.__recanvas.input.proxy;\n      if (nativeActive() !== proxy) { try { proxy.focus({ preventScroll: true }); } catch { /* ignore */ } }\n      if (nativeActive() !== proxy || w.__recanvas.input.proxyFor !== target) return { wait: 'element is not focused' };\n      return { value: { empty: len === 0 } };\n    },\n\n    selectOptions(selector, options) {\n      const r = one(selector);\n      if (!r.el) return r;\n      try { return { value: withDoc(() => injected().selectOptions(r.el, options)) }; } catch (e) { return { error: String(e && e.message || e) }; }\n    },\n    setInputFiles(selector, payloads) {\n      const r = one(selector);\n      if (!r.el) return r;\n      const res = injected().setInputFiles(r.el, payloads);\n      return res ? { error: res } : { value: true };\n    },\n    dispatchEvent(selector, type, init) {\n      const r = one(selector);\n      if (!r.el) return r;\n      withDoc(() => injected().dispatchEvent(r.el, type, init || {}));\n      return { value: true };\n    },\n    scrollIntoView(selector) {\n      const r = one(selector);\n      if (!r.el) return r;\n      const vis = withDoc(() => injected().elementState(r.el, 'visible'));\n      if (!vis.matches) return { wait: 'element is not visible' };\n      const rr = rectOf(r.el);\n      if (!inViewport(rr)) expose(r.el, rr);\n      return { value: true };\n    },\n    boundingBox(selector) {\n      const r = one(selector);\n      if (!r.el) return r;\n      const vis = withDoc(() => injected().elementState(r.el, 'visible'));\n      return { value: vis.matches ? rectOf(r.el) : null };\n    },\n    prop(selector, kind, name) {\n      const r = one(selector);\n      if (!r.el) return r;\n      const el = r.el;\n      if (kind === 'textContent') return { value: el.textContent };\n      if (kind === 'innerText') return { value: el.innerText };\n      if (kind === 'innerHTML') return { value: el.innerHTML };\n      if (kind === 'attr') return { value: el.getAttribute(name) };\n      if (kind === 'inputValue') {\n        const t = withDoc(() => injected().retarget(el, 'follow-label')) || el;\n        if (!['input', 'textarea', 'select'].includes(t.localName)) return { error: 'Error: Node is not an <input>, <textarea> or <select> element' };\n        return { value: t.value };\n      }\n      return { error: 'unknown property ' + kind };\n    },\n    all(selector, kind) {\n      const els = query(selector);\n      return { value: els.map(e => (kind === 'innerText' ? e.innerText : e.textContent)) };\n    },\n    ariaSnapshot(selector, mode) {\n      const r = one(selector);\n      if (!r.el) return r;\n      return { value: withDoc(() => injected().ariaSnapshot(r.el, { mode: mode || 'default' })) };\n    },\n    async evaluate(selector, src, arg, all) {\n      let target;\n      if (all) target = query(selector);\n      else { const r = one(selector); if (!r.el) return r; target = r.el; }\n      const fn = (0, eval)('(' + src + ')');\n      return { value: await fn(target, arg) };\n    },\n  };\n  function safePreview(el) {\n    try { return withDoc(() => injected().previewNode(el)); } catch { return '<' + el.localName + '>'; }\n  }\n  Object.defineProperty(w, '__recanvasDriver', { value: api, configurable: true });\n})();\n";

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, basename, extname } from "node:path";
var require2 = createRequire(import.meta.url);
var ACTION_TIMEOUT = 1e4;
var cachedSource = null;
function injectedScriptSource() {
  if (cachedSource) return cachedSource;
  const bundle = readFileSync(join(dirname(require2.resolve("playwright-core/package.json")), "lib", "coreBundle.js"), "utf8");
  const marker = bundle.indexOf("generated/injectedScriptSource.ts");
  if (marker < 0) throw new Error("recanvas: no injected script source found in playwright-core");
  const start = bundle.indexOf(" = '", marker) + 3;
  const end = bundle.indexOf("';\n", start) + 1;
  cachedSource = (0, eval)(bundle.slice(start, end));
  return cachedSource;
}
function initScript(browserName) {
  const opts = { isUnderTest: false, sdkLanguage: "javascript", frameSeq: 0, testIdAttributeName: "data-testid", stableRafCount: 1, browserName, shouldPrependErrorPrefix: false, isUtilityWorld: false, customEngines: [] };
  const factory = `function () { const module = {}; ${injectedScriptSource()}
 return new (module.exports.InjectedScript())(globalThis, ${JSON.stringify(opts)}); }`;
  return browser_default.replace("__PW_INJECTED_FACTORY__", () => factory);
}
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
var TimeoutError = class extends Error {
  name = "TimeoutError";
};
async function call(page, method, ...args) {
  return page.evaluate(([m, a]) => {
    const api = window.__recanvasDriver;
    if (!api || !window.__recanvas) return { wait: "waiting for the canvas renderer" };
    return api[m](...a);
  }, [method, args]);
}
async function callAfterFrame(page, method, ...args) {
  return page.evaluate(async ([m, a]) => {
    const api = window.__recanvasDriver;
    if (!api || !window.__recanvas) return { wait: "waiting for the canvas renderer" };
    await api.frame();
    return api[m](...a);
  }, [method, args]);
}
async function retry(_page, what, timeout, step) {
  const t = timeout ?? ACTION_TIMEOUT;
  const deadline = Date.now() + (t || 1e9);
  const waits = [0, 20, 50, 100, 100, 500];
  let last = "waiting";
  for (let i = 0; ; i++) {
    let r;
    try {
      r = await step();
    } catch (e) {
      const msg = String(e.message);
      if (/Execution context was destroyed|Cannot find context|Target page, context or browser has been closed/.test(msg) && !/has been closed/.test(msg)) {
        await sleep(50);
        continue;
      }
      throw e;
    }
    if (r.error) throw new Error(`${what}: ${r.error}`);
    if (!r.wait) return r;
    last = r.wait;
    if (Date.now() > deadline) throw new TimeoutError(`${what}: Timeout ${t}ms exceeded.
Call log:
  - ${last}`);
    await sleep(waits[Math.min(i, waits.length - 1)]);
  }
}
var LOCATOR_FACTORIES = /* @__PURE__ */ new Set([
  "locator",
  "getByRole",
  "getByText",
  "getByLabel",
  "getByPlaceholder",
  "getByTitle",
  "getByAltText",
  "getByTestId",
  "filter",
  "first",
  "last",
  "nth",
  "and",
  "or",
  "describe"
]);
function isLocator(v) {
  return !!v && typeof v === "object" && v._apiName === "Locator";
}
function wrapLocator(page, real) {
  const sel = () => real._selector;
  const desc = (m) => `locator.${m}`;
  async function point(method, o) {
    let intercepted = 0;
    const r = await retry(page, desc(method), o.timeout, async () => {
      const res = await callAfterFrame(page, "actionPoint", sel(), { force: !!o.force, position: o.position, enabled: o.enabled !== false, stable: !o.force, hitTest: o.hitTest, scroll: intercepted });
      if (res.wait && /intercepts pointer events/.test(res.wait)) intercepted++;
      return res;
    });
    return r.point;
  }
  async function withModifiers(mods, fn) {
    const keys = (mods ?? []).map((m) => m === "ControlOrMeta" ? process.platform === "darwin" ? "Meta" : "Control" : m);
    for (const k of keys) await page.keyboard.down(k);
    try {
      return await fn();
    } finally {
      for (const k of keys.reverse()) await page.keyboard.up(k);
    }
  }
  async function now(method, api, ...args) {
    const r = await call(page, api, ...args);
    if (r.error) throw new Error(`${desc(method)}: ${r.error}`);
    return r.value;
  }
  async function stateOf(state, timeout) {
    const r = await retry(page, desc("is" + state), timeout, () => call(page, "state", sel(), state));
    return r.value.matches;
  }
  const overrides = {
    async click(o = {}) {
      const p = await point("click", o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.click(p.x, p.y, { button: o.button, clickCount: o.clickCount, delay: o.delay }));
    },
    async dblclick(o = {}) {
      const p = await point("dblclick", o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.dblclick(p.x, p.y, { button: o.button, delay: o.delay }));
    },
    async tap(o = {}) {
      const p = await point("tap", o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.touchscreen.tap(p.x, p.y));
    },
    async hover(o = {}) {
      const p = await point("hover", { ...o, enabled: false });
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.move(p.x, p.y, { steps: o.steps }));
    },
    async focus(o = {}) {
      await retry(page, desc("focus"), o.timeout, () => call(page, "focus", sel()));
    },
    async blur(o = {}) {
      await retry(page, desc("blur"), o.timeout, () => call(page, "blur", sel()));
    },
    async fill(value, o = {}) {
      const r = await retry(page, desc("fill"), o.timeout, () => callAfterFrame(page, "prepareFill", sel(), !!o.force));
      if (r.value === "contenteditable") {
        await page.keyboard.press("ControlOrMeta+A");
      }
      if (value === "") {
        if (!r.value.empty) await page.keyboard.press("Delete");
      } else await page.keyboard.insertText(value);
    },
    async clear(o = {}) {
      return overrides.fill("", o);
    },
    async press(key, o = {}) {
      await retry(page, desc("press"), o.timeout, () => call(page, "focus", sel()));
      await page.keyboard.press(key, { delay: o.delay });
    },
    async pressSequentially(text, o = {}) {
      await retry(page, desc("pressSequentially"), o.timeout, () => call(page, "focus", sel()));
      await page.keyboard.type(text, { delay: o.delay });
    },
    async type(text, o = {}) {
      return overrides.pressSequentially(text, o);
    },
    async setChecked(checked, o = {}) {
      const isChecked = await stateOf("checked", o.timeout).catch(async () => {
        throw new Error(`${desc("setChecked")}: Not a checkbox or radio button`);
      });
      if (isChecked === checked) return;
      const p = await point(checked ? "check" : "uncheck", o);
      if (o.trial) return;
      await page.mouse.click(p.x, p.y);
      const now2 = await stateOf("checked", o.timeout);
      if (now2 !== checked) throw new Error(`${desc(checked ? "check" : "uncheck")}: Clicking the checkbox did not change its state`);
    },
    async check(o = {}) {
      return overrides.setChecked(true, o);
    },
    async uncheck(o = {}) {
      return overrides.setChecked(false, o);
    },
    async selectOption(values, o = {}) {
      const list = values == null ? [] : Array.isArray(values) ? values : [values];
      const opts = list.map((v) => typeof v === "string" ? { valueOrLabel: v } : v);
      const r = await retry(page, desc("selectOption"), o.timeout, async () => {
        const x = await call(page, "selectOptions", sel(), opts);
        if (typeof x.value === "string" && x.value.startsWith("error:")) return { wait: x.value.slice(6) };
        return x;
      });
      return r.value;
    },
    async setInputFiles(files, o = {}) {
      const list = Array.isArray(files) ? files : [files];
      const payloads = list.map((f) => {
        if (typeof f === "string") return { name: basename(f), mimeType: mimeOf(f), buffer: readFileSync(f).toString("base64"), lastModifiedMs: Date.now() };
        return { name: f.name, mimeType: f.mimeType, buffer: Buffer.from(f.buffer).toString("base64"), lastModifiedMs: Date.now() };
      });
      await retry(page, desc("setInputFiles"), o.timeout, () => call(page, "setInputFiles", sel(), payloads));
    },
    async dispatchEvent(type, init, o = {}) {
      await retry(page, desc("dispatchEvent"), o.timeout, () => call(page, "dispatchEvent", sel(), type, init ?? {}));
    },
    async scrollIntoViewIfNeeded(o = {}) {
      await retry(page, desc("scrollIntoViewIfNeeded"), o.timeout, () => call(page, "scrollIntoView", sel()));
    },
    async boundingBox(o = {}) {
      return (await retry(page, desc("boundingBox"), o.timeout, () => call(page, "boundingBox", sel()))).value ?? null;
    },
    async textContent(o = {}) {
      return (await retry(page, desc("textContent"), o.timeout, () => call(page, "prop", sel(), "textContent"))).value;
    },
    async innerText(o = {}) {
      return (await retry(page, desc("innerText"), o.timeout, () => call(page, "prop", sel(), "innerText"))).value;
    },
    async innerHTML(o = {}) {
      return (await retry(page, desc("innerHTML"), o.timeout, () => call(page, "prop", sel(), "innerHTML"))).value;
    },
    async inputValue(o = {}) {
      return (await retry(page, desc("inputValue"), o.timeout, () => call(page, "prop", sel(), "inputValue"))).value;
    },
    async getAttribute(name, o = {}) {
      return (await retry(page, desc("getAttribute"), o.timeout, () => call(page, "prop", sel(), "attr", name))).value;
    },
    async allTextContents() {
      return await now("allTextContents", "all", sel(), "textContent") ?? [];
    },
    async allInnerTexts() {
      return await now("allInnerTexts", "all", sel(), "innerText") ?? [];
    },
    async count() {
      return await now("count", "count", sel()) ?? 0;
    },
    async isVisible() {
      return !!await now("isVisible", "isVisible", sel());
    },
    async isHidden() {
      return !await now("isHidden", "isVisible", sel());
    },
    async isChecked(o = {}) {
      return stateOf("checked", o.timeout);
    },
    async isDisabled(o = {}) {
      return stateOf("disabled", o.timeout);
    },
    async isEnabled(o = {}) {
      return stateOf("enabled", o.timeout);
    },
    async isEditable(o = {}) {
      return stateOf("editable", o.timeout);
    },
    async all() {
      const n = (await call(page, "count", sel())).value ?? 0;
      return Array.from({ length: n }, (_, i) => wrapLocator(page, real.nth(i)));
    },
    async waitFor(o = {}) {
      const state = o.state ?? "visible";
      await retry(page, desc("waitFor"), o.timeout ?? 3e4, async () => {
        const n = (await call(page, "count", sel())).value ?? 0;
        if (state === "attached") return n ? { value: true } : { wait: "waiting for attached" };
        if (state === "detached") return n ? { wait: "waiting for detached" } : { value: true };
        const v = (await call(page, "isVisible", sel())).value;
        if (state === "visible") return v ? { value: true } : { wait: "waiting for visible" };
        return v ? { wait: "waiting for hidden" } : { value: true };
      });
    },
    async evaluate(fn, arg, o = {}) {
      const src = typeof fn === "function" ? fn.toString() : `() => (${String(fn)})`;
      return (await retry(page, desc("evaluate"), o.timeout, () => call(page, "evaluate", sel(), src, arg, false))).value;
    },
    async evaluateAll(fn, arg) {
      const src = typeof fn === "function" ? fn.toString() : `() => (${String(fn)})`;
      return now("evaluateAll", "evaluate", sel(), src, arg, true);
    },
    async screenshot(o = {}) {
      const r = await retry(page, desc("screenshot"), o.timeout, () => call(page, "boundingBox", sel()));
      return page.screenshot({ ...o, clip: r.value });
    },
    async highlight() {
    },
    async ariaSnapshot(o = {}) {
      return (await retry(page, desc("ariaSnapshot"), o.timeout, () => call(page, "ariaSnapshot", sel(), o.mode))).value;
    },
    async _expect(expression, options) {
      return canvasExpect(page, sel(), expression, options);
    }
  };
  return new Proxy(real, {
    get(target, key, receiver) {
      if (typeof key === "string" && key in overrides) return overrides[key];
      const v = Reflect.get(target, key, receiver);
      if (typeof v === "function" && typeof key === "string" && LOCATOR_FACTORIES.has(key)) {
        return (...args) => {
          const r = v.apply(target, args);
          return isLocator(r) ? wrapLocator(page, r) : r;
        };
      }
      if (typeof v === "function") return v.bind(target);
      return v;
    }
  });
}
async function canvasExpect(page, selector, expression, options) {
  const { timeout, signal: _signal, title: _title, ...rest } = options;
  void _signal;
  void _title;
  const params = { expression, ...rest, isNot: !!rest.isNot };
  const t = typeof timeout === "number" ? timeout : 5e3;
  const deadline = Date.now() + t;
  const waits = [0, 100, 250, 500, 1e3];
  let last = {};
  const log = [`waiting for ${selector ?? "page"}`];
  for (let i = 0; ; i++) {
    try {
      last = await page.evaluate(([s, p]) => {
        const api = window.__recanvasDriver;
        if (!api || !window.__recanvas) return { matches: p.isNot, missing: true, log: "  waiting for the canvas renderer" };
        return api.expect(s, p);
      }, [selector, params]);
    } catch (e) {
      const msg = String(e.message);
      if (/Execution context was destroyed|Cannot find context/.test(msg)) {
        await sleep(50);
        continue;
      }
      throw e;
    }
    if (last.error) return { matches: params.isNot, errorMessage: "Error: " + last.error.replace(/^Error: /, ""), log };
    if (last.log && log[log.length - 1] !== last.log) log.push(last.log);
    if (last.matches !== params.isNot) return { matches: last.matches };
    if (Date.now() >= deadline) {
      return { matches: params.isNot, received: last.received, log, timedOut: true, errorMessage: last.missing ? "element(s) not found" : void 0 };
    }
    await sleep(Math.min(waits[Math.min(i, waits.length - 1)], Math.max(0, deadline - Date.now())));
  }
}
var LOCATOR_PAGE_METHODS = /* @__PURE__ */ new Set(["locator", "getByRole", "getByText", "getByLabel", "getByPlaceholder", "getByTitle", "getByAltText", "getByTestId"]);
var wrapped = /* @__PURE__ */ new WeakMap();
var proxies = /* @__PURE__ */ new WeakSet();
function wrapPage(page) {
  if (proxies.has(page)) return page;
  const have = wrapped.get(page);
  if (have) return have;
  const p = new Proxy(page, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof v === "function" && typeof key === "string" && LOCATOR_PAGE_METHODS.has(key)) {
        return (...args) => wrapLocator(target, v.apply(target, args));
      }
      if (typeof v === "function") return v.bind(target);
      return v;
    }
  });
  wrapped.set(page, p);
  proxies.add(p);
  return p;
}
var installed = /* @__PURE__ */ new WeakSet();
var contexts = /* @__PURE__ */ new WeakSet();
async function canvasPage(page, browserName) {
  if (proxies.has(page)) return page;
  if (!installed.has(page)) {
    installed.add(page);
    await page.addInitScript(initScript(browserName));
  }
  return wrapPage(page);
}
function canvasContext(context, browserName) {
  if (contexts.has(context)) return context;
  contexts.add(context);
  const newPage = context.newPage.bind(context);
  context.newPage = async () => canvasPage(await newPage(), browserName);
  return context;
}
function mimeOf(f) {
  const e = extname(f).toLowerCase();
  return { ".json": "application/json", ".txt": "text/plain", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".csv": "text/csv", ".md": "text/markdown", ".pdf": "application/pdf" }[e] ?? "application/octet-stream";
}
export {
  canvasContext,
  canvasPage,
  wrapLocator,
  wrapPage
};
