// The page side of the Playwright driver (an init script, see playwright.ts).
// Playwright's own InjectedScript (selector engines, roles, accessible names, text matching and
// expect matchers) runs in the page against the drawn element tree
// (window.__recanvas.doc) instead of the DOM, so locators keep exactly Playwright's semantics.
// The factory placeholder below is replaced by playwright.ts with a function returning a new InjectedScript.
(() => {
  const w = window;
  // captured before page scripts (and page.clock) can replace it
  const nativeRAF = w.requestAnimationFrame.bind(w);
  const factory = __PW_INJECTED_FACTORY__;
  let inj = null;
  const injected = () => inj || (inj = factory());
  const vdoc = () => (w.__recanvas ? w.__recanvas.doc : null);

  function nativeActive() {
    let a = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement').get.call(document);
    while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
    return a;
  }
  function withDoc(fn) {
    const d = vdoc();
    if (!d) return fn(document);
    try { w.__recanvas.engine.ensureLayout(); } catch { /* ignore */ }
    const html = d.documentElement;
    const prev = html.parentNode;
    html.parentNode = d;
    try { return fn(d); } finally { html.parentNode = prev; }
  }

  function query(selector) {
    return withDoc(root => {
      const i = injected();
      return i.querySelectorAll(i.parseSelector(selector), root);
    });
  }

  function strictError(selector, els) {
    try {
      return withDoc(() => injected().strictModeViolationError(injected().parseSelector(selector), els).message);
    } catch {
      return `strict mode violation: ${selector} resolved to ${els.length} elements`;
    }
  }

  /** Single element for an action: { el } | { error } | { wait: reason } */
  function one(selector, strict = true) {
    const els = query(selector);
    if (!els.length) return { wait: 'waiting for element' };
    if (strict && els.length > 1) return { error: strictError(selector, els) };
    return { el: els[0] };
  }

  function rectOf(el) {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  function inViewport(r) {
    return r.x >= 0 && r.y >= 0 && r.x + r.width <= innerWidth && r.y + r.height <= innerHeight;
  }

  // Chrome's "center if needed", per axis (what Playwright's scroll-into-view asks for): an axis the element is
  // fully visible along does not scroll, a hidden one centres it and a partly visible one brings the nearest edge in
  function axisMode(start, size, vsize) {
    const vis = Math.min(start + size, vsize) - Math.max(start, 0);
    return vis <= 0 ? 'center' : 'nearest';
  }
  function expose(el, r) {
    el.scrollIntoView({ block: axisMode(r.y, r.height, innerHeight), inline: axisMode(r.x, r.width, innerWidth) });
  }

  const api = {
    ready() { return !!w.__recanvas; },
    frame() { return new Promise(r => nativeRAF(() => r(true))); },
    count(selector) { return { value: query(selector).length }; },

    async expect(selector, options) {
      const isArray = options.expression === 'to.have.count' || options.expression.endsWith('.array');
      let els;
      try { els = selector ? query(selector) : [vdoc() ? vdoc().documentElement : document.documentElement]; } catch (e) { return { error: String(e && e.message || e) }; }
      if (!isArray && els.length > 1) return { error: strictError(selector, els) };
      if (!els.length && !isArray) {
        const e = options.expression, not = options.isNot;
        let matches;
        let missing = false;
        if (!not && e === 'to.be.hidden') matches = true;
        else if (not && e === 'to.be.visible') matches = false;
        else if (!not && e === 'to.be.detached') matches = true;
        else if (not && e === 'to.be.attached') matches = false;
        else if (not && e === 'to.be.in.viewport') matches = false;
        else { matches = not; missing = true; }
        return { matches, missing, log: '  locator resolved to 0 elements' };
      }
      if (options.expression === 'to.be.in.viewport') {
        const r = rectOf(els[0]);
        const ix = Math.max(0, Math.min(r.x + r.width, innerWidth) - Math.max(r.x, 0)), iy = Math.max(0, Math.min(r.y + r.height, innerHeight) - Math.max(r.y, 0));
        const ratio = r.width * r.height > 0 ? (ix * iy) / (r.width * r.height) : 0;
        return { matches: ratio > 0 && ratio > (options.expectedNumber ?? 0) - 1e-9, received: { value: `viewport ratio ${ratio}` } };
      }
      try {
        // expectSingleElement is async but completes synchronously for everything except viewport ratios (handled above)
        const pending = withDoc(() => { const i = injected(); return isArray ? i.expectArray(els, options) : i.expectSingleElement(els[0], options); });
        const core = await pending;
        return { matches: core.matches, received: core.received === undefined ? undefined : { value: core.received }, log: isArray ? `  locator resolved to ${els.length} element${els.length === 1 ? '' : 's'}` : '  locator resolved to ' + safePreview(els[0]) };
      } catch (e) { return { error: String(e && e.message || e) }; }
    },

    /** Point to click for an action, after actionability checks and scrolling into view. */
    actionPoint(selector, o) {
      const r1 = one(selector);
      if (!r1.el) return r1;
      const el = r1.el;
      if (!o.force) {
        const vis = withDoc(() => injected().elementState(el, 'visible'));
        if (!vis.matches) return { wait: 'element is not visible' };
        if (o.enabled) {
          const en = withDoc(() => injected().elementState(el, 'enabled'));
          if (!en.matches) return { wait: 'element is not enabled' };
        }
      }
      let r = rectOf(el);
      const pt = () => o.position ? { x: r.x + o.position.x, y: r.y + o.position.y } : { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      let p = pt();
      const forced = [null, { block: 'end', inline: 'end' }, { block: 'center', inline: 'center' }, { block: 'start', inline: 'start' }][(o.scroll || 0) % 4];
      if (forced) {
        el.scrollIntoView(forced);
        r = rectOf(el); p = pt();
      } else if (!inViewport(r) && !(p.x >= 0 && p.y >= 0 && p.x < innerWidth && p.y < innerHeight && o.position)) {
        expose(el, r);
        r = rectOf(el); p = pt();
      }
      if (o.stable) {
        const key = `${r.x},${r.y},${r.width},${r.height}`;
        if (w.__recanvasLastRect !== key) { w.__recanvasLastRect = key; return { wait: 'element is not stable' }; }
      }
      // clip the point into the viewport like Playwright's quad clipping
      p.x = Math.max(0, Math.min(innerWidth - 1, p.x)); p.y = Math.max(0, Math.min(innerHeight - 1, p.y));
      if (!o.force && o.hitTest !== false) {
        const hit = withDoc(() => injected().expectHitTarget(p, el));
        if (hit !== 'done') return { wait: `${hit.hitTargetDescription || 'another element'} intercepts pointer events` };
      }
      w.__recanvasLastRect = null;
      return { point: p };
    },

    state(selector, state, strict = true) {
      const r = one(selector, strict);
      if (!r.el) return r;
      try { return withDoc(() => ({ value: injected().elementState(r.el, state) })); } catch (e) { return { error: String(e && e.message || e) }; }
    },

    isVisible(selector) {
      const els = query(selector);
      if (els.length > 1) return { error: strictError(selector, els) };
      if (!els.length) return { value: false };
      return { value: withDoc(() => injected().elementState(els[0], 'visible').matches) };
    },

    focus(selector) {
      const r = one(selector);
      if (!r.el) return r;
      r.el.focus();
      return { value: true };
    },
    blur(selector) {
      const r = one(selector);
      if (!r.el) return r;
      r.el.blur();
      return { value: true };
    },

    /** Focus a text field and select all of it, ready for the keyboard to replace its value. */
    prepareFill(selector, force) {
      const r = one(selector);
      if (!r.el) return r;
      const el = r.el;
      if (!force) {
        const vis = withDoc(() => injected().elementState(el, 'visible'));
        if (!vis.matches) return { wait: 'element is not visible' };
        let ed;
        try { ed = withDoc(() => injected().elementState(el, 'editable')); } catch (e) { return { error: String(e && e.message || e) }; }
        if (!ed.matches) return { wait: `element is not editable (${ed.received})` };
      }
      const target = withDoc(() => injected().retarget(el, 'follow-label')) || el;
      const ln = target.localName;
      if (ln !== 'input' && ln !== 'textarea') {
        if (target.getAttribute && target.getAttribute('contenteditable') != null) { target.focus(); return { value: 'contenteditable' }; }
        return { error: 'Error: Element is not an <input>, <textarea> or [contenteditable] element' };
      }
      const t = (target.getAttribute('type') || 'text').toLowerCase();
      if (['checkbox', 'radio', 'file', 'button', 'submit', 'reset', 'image', 'range', 'color'].includes(t)) return { error: `Error: Input of type "${t}" cannot be filled` };
      target.focus();
      const len = target.value.length;
      target.setSelectionRange(0, len);
      try { w.__recanvas.input.syncProxyFromEl(); } catch { /* ignore */ }
      const proxy = w.__recanvas.input.proxy;
      if (nativeActive() !== proxy) { try { proxy.focus({ preventScroll: true }); } catch { /* ignore */ } }
      if (nativeActive() !== proxy || w.__recanvas.input.proxyFor !== target) return { wait: 'element is not focused' };
      return { value: { empty: len === 0 } };
    },

    selectOptions(selector, options) {
      const r = one(selector);
      if (!r.el) return r;
      try { return { value: withDoc(() => injected().selectOptions(r.el, options)) }; } catch (e) { return { error: String(e && e.message || e) }; }
    },
    setInputFiles(selector, payloads) {
      const r = one(selector);
      if (!r.el) return r;
      const res = injected().setInputFiles(r.el, payloads);
      return res ? { error: res } : { value: true };
    },
    dispatchEvent(selector, type, init) {
      const r = one(selector);
      if (!r.el) return r;
      withDoc(() => injected().dispatchEvent(r.el, type, init || {}));
      return { value: true };
    },
    scrollIntoView(selector) {
      const r = one(selector);
      if (!r.el) return r;
      const vis = withDoc(() => injected().elementState(r.el, 'visible'));
      if (!vis.matches) return { wait: 'element is not visible' };
      const rr = rectOf(r.el);
      if (!inViewport(rr)) expose(r.el, rr);
      return { value: true };
    },
    boundingBox(selector) {
      const r = one(selector);
      if (!r.el) return r;
      const vis = withDoc(() => injected().elementState(r.el, 'visible'));
      return { value: vis.matches ? rectOf(r.el) : null };
    },
    prop(selector, kind, name) {
      const r = one(selector);
      if (!r.el) return r;
      const el = r.el;
      if (kind === 'textContent') return { value: el.textContent };
      if (kind === 'innerText') return { value: el.innerText };
      if (kind === 'innerHTML') return { value: el.innerHTML };
      if (kind === 'attr') return { value: el.getAttribute(name) };
      if (kind === 'inputValue') {
        const t = withDoc(() => injected().retarget(el, 'follow-label')) || el;
        if (!['input', 'textarea', 'select'].includes(t.localName)) return { error: 'Error: Node is not an <input>, <textarea> or <select> element' };
        return { value: t.value };
      }
      return { error: 'unknown property ' + kind };
    },
    all(selector, kind) {
      const els = query(selector);
      return { value: els.map(e => (kind === 'innerText' ? e.innerText : e.textContent)) };
    },
    ariaSnapshot(selector, mode) {
      const r = one(selector);
      if (!r.el) return r;
      return { value: withDoc(() => injected().ariaSnapshot(r.el, { mode: mode || 'default' })) };
    },
    async evaluate(selector, src, arg, all) {
      let target;
      if (all) target = query(selector);
      else { const r = one(selector); if (!r.el) return r; target = r.el; }
      const fn = (0, eval)('(' + src + ')');
      return { value: await fn(target, arg) };
    },
  };
  function safePreview(el) {
    try { return withDoc(() => injected().previewNode(el)); } catch { return '<' + el.localName + '>'; }
  }
  Object.defineProperty(w, '__recanvasDriver', { value: api, configurable: true });
})();
