/** The bundled source of a worker (see scripts/build.mjs). */
declare module 'inline-worker:*' { const source: string; export default source; }
/** A script as text, for injecting into a page. */
declare module '*/browser.js' { const source: string; export default source; }
