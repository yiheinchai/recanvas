var ID = "virtual:recanvas/react-dom-client";
var ENGINE = /[\\/]engine\.production\.js$|[\\/]recanvas[\\/]dist[\\/]engine\.js$/;
function recanvas(options = {}) {
  const { preload = true, bundleReactDom = false, ...settings } = options;
  let building = false;
  let base = "/";
  return {
    name: "recanvas",
    enforce: "pre",
    config: () => ({ optimizeDeps: { include: ["react-dom", "react-dom/client", "recanvas/client"] } }),
    configResolved(c) {
      building = c.command === "build";
      base = c.base;
    },
    resolveId(source, importer) {
      if (source === ID) return `\0${ID}`;
      if (source !== "react-dom/client" || !importer || importer.includes(ID) || /[\\/]recanvas[\\/]dist[\\/]|[\\/]\.vite[\\/]/.test(importer)) return null;
      return `\0${ID}`;
    },
    load(id) {
      if (id !== `\0${ID}`) return null;
      const s = JSON.stringify(settings);
      return `${bundleReactDom ? `import { createRoot, hydrateRoot } from 'react-dom/client';
` : ""}import { configure } from 'recanvas/client';
configure(${bundleReactDom ? `{ ...${s}, reactDom: { createRoot, hydrateRoot } }` : s});
export * from 'recanvas/client';
export { default } from 'recanvas/client';`;
    },
    generateBundle(_o, bundle) {
      for (const f of Object.values(bundle)) {
        if (f.type === "chunk" && f.moduleIds.some((m) => ENGINE.test(m)) && !f.isEntry) f.code = `//# allFunctionsCalledOnLoad
${f.code}`;
      }
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const { urlParam: u, storageKey: k, renderer = "auto" } = settings;
        const engine = building && preload && ctx.bundle ? Object.values(ctx.bundle).find((f) => f.type === "chunk" && !f.isEntry && f.moduleIds.some((m) => ENGINE.test(m))) : null;
        const href = engine ? `${base === "./" || base === "" ? "../".repeat(ctx.path.replace(/^\//, "").split("/").length - 1) || "./" : base}${engine.fileName}` : null;
        if (!u && !k && renderer !== "dom") return href ? [{ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href }, injectTo: "head" }] : void 0;
        const load = href ? `else{var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=${JSON.stringify(href)};document.head.appendChild(l)}` : "";
        const pick = (e) => `(${e}).find(function(v){return v==='dom'||v==='canvas'||v==='auto'})`;
        const code = `try{var r=${pick(`[${[u ? `new URLSearchParams(location.search).get(${JSON.stringify(u)})` : "", k ? `localStorage.getItem(${JSON.stringify(k)})` : "", JSON.stringify(renderer)].filter(Boolean).join(",")}]`)};if(r==='dom')window.__recanvasDom=true;${load}}catch(e){}`;
        return [{ tag: "script", children: `(function(){${code}})()`, injectTo: "head" }];
      }
    }
  };
}
export {
  recanvas as default
};
