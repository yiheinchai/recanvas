import { version as reactVersion } from "react";
import { chooseRenderer, fellBack, options as settings } from "./runtime.js";
import { holdListeners, releaseListeners } from "./runtime.js";
import { restoreAccessors } from "./runtime.js";
import { configure, supportsCanvas, currentRenderer } from "./runtime.js";
var version = reactVersion;
var engine = null;
var domClient = null;
var loadEngine = () => engine ??= (process.env.NODE_ENV === "production" ? import("./engine.production.js") : import("./engine.js")).then((m) => m.load());
var loadDom = () => domClient ??= import("react-dom/client").then((m) => {
  const c = "createRoot" in m ? m : m.default;
  if (c.createRoot === createRoot) throw new Error("recanvas: 'react-dom/client' is aliased to recanvas inside recanvas too, so there is no DOM renderer. Leave imports from recanvas itself out of the alias.");
  return c;
});
function preload() {
  if (chooseRenderer() === "canvas") void loadEngine();
  else if (!settings.reactDom) void loadDom();
}
function deferred(make) {
  let root = null;
  let queue = [];
  const run = (f) => {
    if (root) f(root);
    else queue?.push(f);
  };
  make().then((r) => {
    root = r;
    const q = queue ?? [];
    queue = null;
    for (const f of q) f(r);
  }, (e) => {
    queue = null;
    reportError(e);
  });
  return { render: (children) => run((r) => r.render(children)), unmount: () => run((r) => r.unmount()) };
}
var release = () => {
  releaseListeners();
  restoreAccessors();
};
var dom = (container, make) => {
  void container;
  release();
  return loadDom().then(make);
};
function createRoot(container, options) {
  if (!container || container.nodeType !== 1 && container.nodeType !== 9 && container.nodeType !== 11) throw new Error("createRoot(...): Target container is not a DOM element.");
  const viaDom = () => dom(container, (m) => m.createRoot(container, options));
  if (chooseRenderer() === "dom") {
    if (!settings.reactDom) return deferred(viaDom);
    release();
    return settings.reactDom.createRoot(container, options);
  }
  return deferred(async () => {
    let m;
    try {
      m = await loadEngine();
    } catch (e) {
      fellBack(`the canvas renderer did not start: ${e?.message ?? e}`);
      return viaDom();
    }
    const no = m.refuses(container);
    if (no) {
      if (!m.running) {
        fellBack(no);
        return viaDom();
      }
      console.warn(`recanvas: a root is rendered to the DOM (${no}).`);
      return loadDom().then((d) => d.createRoot(container, options));
    }
    holdListeners();
    return m.createRoot(container, options);
  });
}
function hydrateRoot(container, children, options) {
  if (chooseRenderer() === "canvas" && container.nodeType === 1) {
    const root = createRoot(container, options);
    root.render(children);
    return root;
  }
  if (settings.reactDom) {
    release();
    return settings.reactDom.hydrateRoot(container, children, options);
  }
  return deferred(() => dom(container, (m) => m.hydrateRoot(container, children, options)));
}
var client_default = { createRoot, hydrateRoot, version };
export {
  configure,
  createRoot,
  currentRenderer,
  client_default as default,
  hydrateRoot,
  preload,
  supportsCanvas,
  version
};
