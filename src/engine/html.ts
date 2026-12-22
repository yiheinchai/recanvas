// Minimal HTML parser/serializer producing virtual (canvas) nodes. Used for
// dangerouslySetInnerHTML and innerHTML on virtual elements, so markup never
// becomes browser DOM in canvas mode.

import { CElement, CText, CComment, CFragment, CNode, SVG_NS, HTML_NS, ELEMENT_NODE, TEXT_NODE, COMMENT_NODE, VOID_ELEMENTS } from './dom';

const ENT: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', hellip: '…', rarr: '→', larr: '←', uarr: '↑', darr: '↓', harr: '↔',
  rArr: '⇒', lArr: '⇐', hArr: '⇔', ge: '≥', le: '≤', ne: '≠', times: '×', divide: '÷', plusmn: '±', deg: '°', micro: 'µ', middot: '·', bull: '•', copy: '©', reg: '®',
  trade: '™', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', theta: 'θ', lambda: 'λ',
  mu: 'μ', pi: 'π', sigma: 'σ', tau: 'τ', phi: 'φ', omega: 'ω', Delta: 'Δ', Sigma: 'Σ', Omega: 'Ω', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾', asymp: '≈',
  infin: '∞', minus: '−', sect: '§', para: '¶', dagger: '†', Dagger: '‡', prime: '′', Prime: '″', zwj: '\u200d', zwnj: '\u200c', shy: '\u00ad', thinsp: '\u2009', ensp: '\u2002',
  emsp: '\u2003', check: '✓', cross: '✗', larrb: '⇤', rarrb: '⇥', sim: '∼', equiv: '≡', there4: '∴', not: '¬', and: '∧', or: '∨', cent: '¢', pound: '£', euro: '€', yen: '¥',
  iexcl: '¡', iquest: '¿', acute: '´', cedil: '¸', ordf: 'ª', ordm: 'º', eacute: 'é', egrave: 'è', aacute: 'á', agrave: 'à', ouml: 'ö', uuml: 'ü', auml: 'ä', szlig: 'ß',
  ccedil: 'ç', ntilde: 'ñ', iacute: 'í', oacute: 'ó', uacute: 'ú',
};

export function decodeEntities(s: string): string {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);?/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch { return m; }
    }
    const v = ENT[e];
    return v ?? m;
  });
}

const SVG_ATTR_FIX: Record<string, string> = {
  viewbox: 'viewBox', preserveaspectratio: 'preserveAspectRatio', gradientunits: 'gradientUnits', gradienttransform: 'gradientTransform',
  patternunits: 'patternUnits', stddeviation: 'stdDeviation', basefrequency: 'baseFrequency', numoctaves: 'numOctaves', stitchtiles: 'stitchTiles',
  markerwidth: 'markerWidth', markerheight: 'markerHeight', refx: 'refX', refy: 'refY', textlength: 'textLength', lengthadjust: 'lengthAdjust',
  clippathunits: 'clipPathUnits', maskunits: 'maskUnits', patterntransform: 'patternTransform', spreadmethod: 'spreadMethod', pathlength: 'pathLength',
};
const SVG_TAG_FIX: Record<string, string> = { lineargradient: 'linearGradient', radialgradient: 'radialGradient', clippath: 'clipPath', foreignobject: 'foreignObject', textpath: 'textPath', feturbulence: 'feTurbulence', fegaussianblur: 'feGaussianBlur' };

const AUTO_CLOSE: Record<string, Set<string>> = {
  p: new Set(['p', 'div', 'ul', 'ol', 'table', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'blockquote', 'section', 'header', 'footer', 'hr', 'details', 'dl', 'figure']),
  li: new Set(['li']),
  dt: new Set(['dt', 'dd']), dd: new Set(['dt', 'dd']),
  tr: new Set(['tr']), td: new Set(['td', 'th', 'tr']), th: new Set(['td', 'th', 'tr']),
  option: new Set(['option']),
};

export function parseHTML(html: string, ns = HTML_NS): CFragment {
  const frag = new CFragment();
  const stack: (CElement | CFragment)[] = [frag];
  const nsStack: string[] = [ns];
  const top = () => stack[stack.length - 1];
  let i = 0;
  const n = html.length;
  const pushText = (t: string) => {
    if (!t) return;
    const parent = top();
    const last = parent.childNodes[parent.childNodes.length - 1];
    if (last && last.nodeType === TEXT_NODE) (last as CText).data = (last as CText).data + t;
    else parent.appendChild(new CText(t));
  };
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { pushText(decodeEntities(html.slice(i))); break; }
    if (lt > i) pushText(decodeEntities(html.slice(i, lt)));
    i = lt;
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4);
      const data = html.slice(i + 4, end < 0 ? n : end);
      top().appendChild(new CComment(data));
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') { const end = html.indexOf('>', i); i = end < 0 ? n : end + 1; continue; }
    if (html[i + 1] === '/') {
      const end = html.indexOf('>', i);
      const name = html.slice(i + 2, end < 0 ? n : end).trim().toLowerCase();
      i = end < 0 ? n : end + 1;
      // pop to matching
      for (let k = stack.length - 1; k > 0; k--) {
        const el = stack[k] as CElement;
        if (el.localName.toLowerCase() === name) { stack.length = k; nsStack.length = k; break; }
      }
      continue;
    }
    // start tag
    const m = /^<([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(i, i + 64));
    if (!m) { pushText('<'); i++; continue; }
    let tag = m[1].toLowerCase();
    i += m[0].length;
    const attrs: [string, string][] = [];
    let selfClose = false;
    // attributes
    while (i < n) {
      while (i < n && /\s/.test(html[i])) i++;
      if (html[i] === '>') { i++; break; }
      if (html[i] === '/' && html[i + 1] === '>') { selfClose = true; i += 2; break; }
      if (html[i] === '/') { i++; continue; }
      const am = /^[^\s/>=]+/.exec(html.slice(i, i + 256));
      if (!am) { i++; continue; }
      const aname = am[0];
      i += aname.length;
      while (i < n && /\s/.test(html[i])) i++;
      let aval = '';
      if (html[i] === '=') {
        i++;
        while (i < n && /\s/.test(html[i])) i++;
        const q = html[i];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, i + 1);
          aval = html.slice(i + 1, end < 0 ? n : end);
          i = end < 0 ? n : end + 1;
        } else {
          const vm = /^[^\s>]*/.exec(html.slice(i))!;
          aval = vm[0]; i += aval.length;
        }
      }
      attrs.push([aname, decodeEntities(aval)]);
    }
    // implicit closes
    const auto = (t: string) => {
      for (let k = stack.length - 1; k > 0; k--) {
        const el = stack[k] as CElement;
        const closes = AUTO_CLOSE[el.localName];
        if (closes && closes.has(t)) { stack.length = k; nsStack.length = k; return; }
        if (el.localName === 'ul' || el.localName === 'ol' || el.localName === 'table' || el.localName === 'div' || el.localName === 'select') return;
      }
    };
    const curNs = nsStack[nsStack.length - 1];
    let elNs = curNs;
    if (tag === 'svg') elNs = SVG_NS;
    else if (curNs === SVG_NS && (stack[stack.length - 1] as CElement).localName === 'foreignObject') elNs = HTML_NS;
    if (elNs === HTML_NS) auto(tag);
    if (elNs === SVG_NS) tag = SVG_TAG_FIX[tag] ?? tag;
    const el = new CElement(tag, elNs);
    for (const [k, v] of attrs) {
      const key = elNs === SVG_NS ? (SVG_ATTR_FIX[k.toLowerCase()] ?? k) : k.toLowerCase();
      el.setAttribute(key, v);
    }
    top().appendChild(el);
    if (tag === 'style' || tag === 'script' || tag === 'textarea' || tag === 'title') {
      const close = html.toLowerCase().indexOf(`</${tag}`, i);
      const raw = html.slice(i, close < 0 ? n : close);
      if (raw) el.appendChild(new CText(tag === 'textarea' || tag === 'title' ? decodeEntities(raw) : raw));
      const end = close < 0 ? n : html.indexOf('>', close);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (!selfClose && !(elNs === HTML_NS && VOID_ELEMENTS.has(tag))) { stack.push(el); nsStack.push(elNs); }
  }
  return frag;
}

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/\u00a0/g, '&nbsp;');

export function serializeHTML(node: CNode): string {
  if (node.nodeType === TEXT_NODE) {
    const p = node.parentNode;
    if (p && (p.localName === 'style' || p.localName === 'script')) return (node as CText).data;
    return escText((node as CText).data);
  }
  if (node.nodeType === COMMENT_NODE) return `<!--${(node as CComment).data}-->`;
  if (node.nodeType !== ELEMENT_NODE) return node.childNodes.map(serializeHTML).join('');
  const el = node as CElement;
  let s = '<' + el.localName;
  for (const [k, v] of el.attrs) s += v === '' && !el.isSvg ? ` ${k}=""` : ` ${k}="${escAttr(v)}"`;
  if (el.inlineStyle.size && !el.attrs.has('style')) s += ` style="${escAttr(el.style.cssText)}"`;
  s += '>';
  if (!el.isSvg && VOID_ELEMENTS.has(el.localName)) return s;
  s += el.childNodes.map(serializeHTML).join('');
  return s + `</${el.localName}>`;
}
