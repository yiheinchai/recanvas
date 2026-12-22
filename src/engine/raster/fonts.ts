// The page's web fonts, for the raster worker. A worker has its own set of fonts and cannot see the page's, so each face
// the page has loaded is handed over as the bytes of its font file. The page fetches them, not the worker: the page's
// request goes through its service worker and HTTP cache, so it also works offline. (Whether the worker then draws text
// as wide as the page measured it is checked too: see `checks` in client.ts.)

import { faceKey, unq, type FaceDesc, type FaceMsg } from './ops';

/** A face's `src`, with absolute URLs. */
const sources = new Map<string, string>();
/** The style sheets gone through so far, and those of other sites being fetched (their rules cannot be read). */
const seen = new WeakSet<CSSStyleSheet>();
const fetching = new Map<string, Promise<void>>();

function declare(get: (k: string) => string | undefined, base: string) {
  const family = get('font-family'), src = get('src');
  if (!family || !src) return;
  const abs = src.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, (_x, _q, u: string) => { try { return `url("${new URL(u, base).href}")`; } catch { return `url("${u}")`; } });
  try {
    // (a FontFace object spells the descriptors as document.fonts does)
    const f = new FontFace(unq(family), 'local("x")', {
      style: get('font-style') || 'normal', weight: get('font-weight') || 'normal', stretch: get('font-stretch') || 'normal',
      unicodeRange: get('unicode-range') || 'U+0-10FFFF',
    });
    sources.set(faceKey(descOf(f)), abs);
  } catch { /* an invalid descriptor */ }
}
function declareAll(css: string, base: string) {
  for (const m of css.replace(/\/\*[^]*?\*\//g, '').matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    // (a data: URL has semicolons of its own)
    const body = m[1];
    declare(k => body.match(new RegExp(`(?:^|;)\\s*${k}\\s*:\\s*((?:url\\((?:"[^"]*"|'[^']*'|[^)]*)\\)|[^;])+)`, 'i'))?.[1].trim(), base);
  }
}
const descOf = (f: FontFace): FaceDesc => ({ family: f.family, style: f.style, weight: f.weight, stretch: f.stretch, range: f.unicodeRange });

/** Fetch what the page has loaded already. (A `<link>` without `crossorigin` leaves a response behind that scripts may not
 * read, and a service worker or cache can answer with that one: then under another address.) */
async function get(url: string): Promise<Response> {
  try { return await fetch(url, { cache: 'force-cache' }); } catch (e) {
    if (!/^https?:/.test(url) || new URL(url).origin === location.origin) throw e;
    return fetch(url + (url.includes('?') ? '&' : '?') + 'cors=1');
  }
}
function fetchSheet(href: string) {
  if (!fetching.has(href)) fetching.set(href, get(href).then(async r => { if (r.ok) declareAll(await r.text(), href); }).catch(() => { fetching.delete(href); }));
}
function readSheet(s: CSSStyleSheet, base: string) {
  let rules: CSSRuleList | null = null;
  try { rules = s.cssRules; } catch { /* another site's */ }
  if (!rules) { if (s.href) fetchSheet(s.href); return; }
  const walk = (l: CSSRuleList) => {
    for (const r of Array.from(l)) {
      if (r instanceof CSSFontFaceRule) declare(k => r.style.getPropertyValue(k) || undefined, base);
      else if (r instanceof CSSImportRule) { if (r.styleSheet) readSheet(r.styleSheet, r.styleSheet.href ?? base); }
      else if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules);
    }
  };
  walk(rules);
}
/** Go through the style sheets for `@font-face` rules (`again`: those gone through before too, for rules added since). */
export function readFonts(again = false) {
  for (const s of [...Array.from(document.styleSheets), ...(document.adoptedStyleSheets ?? [])]) {
    if (!again && seen.has(s)) continue;
    seen.add(s);
    readSheet(s, s.href ?? document.baseURI);
  }
}

/** The faces the page has loaded. */
export function loadedFaces(): FaceDesc[] {
  const out: FaceDesc[] = [];
  try { for (const f of document.fonts as unknown as Iterable<FontFace>) if (f.status === 'loaded') out.push(descOf(f)); } catch { /* no font set */ }
  return out;
}

/** What the worker needs to have a face: the font file, or else where it is (null: the face was made by a script, from
 * data nobody else can have). */
export async function faceData(d: FaceDesc): Promise<FaceMsg['src']> {
  const key = faceKey(d);
  readFonts();
  if (!sources.has(key)) await Promise.all(fetching.values());
  if (!sources.has(key)) readFonts(true);
  const src = sources.get(key);
  if (!src) return null;
  // the first entry the browser can use, as it chose. (A local font has no file to send: the worker looks it up.)
  for (const m of src.matchAll(/(url|local)\(\s*("[^"]*"|'[^']*'|[^)]*)\s*\)\s*(?:format\(\s*["']?([\w-]+)["']?[^)]*\))?/g)) {
    if (m[1] === 'local') return src;
    if (m[3] && !/^(woff2?|truetype|opentype|collection)(-variations)?$/i.test(m[3])) continue;
    try {
      const r = await get(unq(m[2]));
      if (r.ok) return await r.arrayBuffer();
    } catch { /* offline, or not allowed by the page's connect-src */ }
  }
  return src;
}
