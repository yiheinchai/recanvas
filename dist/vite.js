var ID = "virtual:recanvas/react-dom-client";
var ENGINE = /[\\/]engine\.production\.js$|[\\/]recanvas[\\/]dist[\\/]engine\.js$/;
function recanvas(options = {}) {
  const { preload = true, ...settings } = options;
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
      return `import { configure } from 'recanvas/client';
configure(${JSON.stringify(settings)});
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
        if (!building || !preload || !ctx.bundle || settings.renderer === "dom" && !settings.urlParam && !settings.storageKey) return;
        const engine = Object.values(ctx.bundle).find((f) => f.type === "chunk" && !f.isEntry && f.moduleIds.some((m) => ENGINE.test(m)));
        if (!engine) return;
        const href = `${base === "./" || base === "" ? "../".repeat(ctx.path.replace(/^\//, "").split("/").length - 1) || "./" : base}${engine.fileName}`;
        if (!settings.urlParam && !settings.storageKey) return [{ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href }, injectTo: "head" }];
        const { urlParam: u, storageKey: k, renderer = "auto" } = settings;
        const code = `try{var r=${u ? `new URLSearchParams(location.search).get(${JSON.stringify(u)})` : "null"}${k ? `||localStorage.getItem(${JSON.stringify(k)})` : ""}||${JSON.stringify(renderer)};if(r!=='dom'){var l=document.createElement('link');l.rel='modulepreload';l.crossOrigin='';l.href=${JSON.stringify(href)};document.head.appendChild(l)}}catch(e){}`;
        return [{ tag: "script", children: code, injectTo: "head" }];
      }
    }
  };
}
export {
  recanvas as default
};
