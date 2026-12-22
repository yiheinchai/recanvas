// Computed style for virtual elements: cascade output → typed values.

import { viewRoot } from '../host';
import { pixel } from '../viewport';
import { type Len, type LenCtx, parseLen, parseNumber, splitWS, splitComma, splitSlash, substituteVars, substituteEnv } from './values';

export type SizeVal = Len | 'auto' | 'min-content' | 'max-content' | 'fit-content' | 'none' | { fitContent: Len } | 'stretch';

export class ComputedStyle {
  display = 'inline';
  position = 'static';
  top: Len | 'auto' = 'auto'; right: Len | 'auto' = 'auto'; bottom: Len | 'auto' = 'auto'; left: Len | 'auto' = 'auto';
  float = 'none'; clear = 'none';
  zIndex: number | 'auto' = 'auto';
  width: SizeVal = 'auto'; height: SizeVal = 'auto';
  minWidth: SizeVal = 'auto'; minHeight: SizeVal = 'auto';
  maxWidth: SizeVal = 'none'; maxHeight: SizeVal = 'none';
  boxSizing = 'content-box';
  marginTop: Len | 'auto' = 0; marginRight: Len | 'auto' = 0; marginBottom: Len | 'auto' = 0; marginLeft: Len | 'auto' = 0;
  paddingTop: Len = 0; paddingRight: Len = 0; paddingBottom: Len = 0; paddingLeft: Len = 0;
  borderTopWidth = 0; borderRightWidth = 0; borderBottomWidth = 0; borderLeftWidth = 0;
  borderTopStyle = 'none'; borderRightStyle = 'none'; borderBottomStyle = 'none'; borderLeftStyle = 'none';
  borderTopColor = 'currentcolor'; borderRightColor = 'currentcolor'; borderBottomColor = 'currentcolor'; borderLeftColor = 'currentcolor';
  // radii: [horizontal, vertical]
  rTL: [Len, Len] = [0, 0]; rTR: [Len, Len] = [0, 0]; rBR: [Len, Len] = [0, 0]; rBL: [Len, Len] = [0, 0];
  overflowX = 'visible'; overflowY = 'visible';
  flexDirection = 'row'; flexWrap = 'nowrap'; flexGrow = 0; flexShrink = 1; flexBasis: SizeVal | 'content' = 'auto'; order = 0;
  justifyContent = 'normal'; alignItems = 'normal'; alignSelf = 'auto'; alignContent = 'normal'; justifyItems = 'normal'; justifySelf = 'auto';
  rowGap: Len | 'normal' = 'normal'; columnGap: Len | 'normal' = 'normal';
  gridTemplateColumns = 'none'; gridTemplateRows = 'none'; gridAutoFlow = 'row'; gridAutoRows = 'auto'; gridAutoColumns = 'auto'; gridTemplateAreas = 'none';
  gridColumnStart = 'auto'; gridColumnEnd = 'auto'; gridRowStart = 'auto'; gridRowEnd = 'auto';
  aspectRatio: number | null = null; aspectAuto = true;
  opacity = 1; transform = 'none'; translate = 'none'; rotate = 'none'; scale = 'none'; transformOrigin = '50% 50%';
  filter = 'none'; backdropFilter = 'none'; boxShadow = 'none'; isolation = 'auto'; mixBlendMode = 'normal'; clipPath = 'none'; contain = 'none'; willChange = 'auto';
  backgroundColor = 'transparent'; backgroundImage = 'none'; backgroundSize = 'auto'; backgroundPositionX = '0%'; backgroundPositionY = '0%';
  backgroundRepeat = 'repeat'; backgroundClip = 'border-box'; backgroundOrigin = 'padding-box'; backgroundAttachment = 'scroll';
  maskImage = 'none'; maskSize = 'auto'; maskPositionX = '0%'; maskPositionY = '0%'; maskRepeat = 'repeat'; maskOrigin = 'border-box'; maskClip = 'border-box'; maskComposite = 'add';
  backfaceVisibility = 'visible'; counterReset = 'none'; counterIncrement = 'none'; counterSet = 'none';
  scrollMarginTop: Len = 0; scrollMarginRight: Len = 0; scrollMarginBottom: Len = 0; scrollMarginLeft: Len = 0;
  scrollPaddingTop: Len | 'auto' = 'auto'; scrollPaddingRight: Len | 'auto' = 'auto'; scrollPaddingBottom: Len | 'auto' = 'auto'; scrollPaddingLeft: Len | 'auto' = 'auto';
  outlineWidth = 3; outlineStyle = 'none'; outlineColor = 'currentcolor'; outlineOffset = 0;
  textOverflow = 'clip'; lineClamp: number | null = null; boxOrient = 'horizontal';
  verticalAlign: string | Len = 'baseline';
  textDecorationLine = 'none'; textDecorationColor = 'currentcolor'; textDecorationStyle = 'solid';
  textDecorationThickness: 'auto' | 'from-font' | Len = 'auto'; textUnderlineOffset: 'auto' | Len = 'auto';
  content = 'normal';
  objectFit = 'fill'; objectPosition = '50% 50%';
  tableLayout = 'auto';
  transitionProperty = 'all'; transitionDuration = '0s'; transitionTimingFunction = 'ease'; transitionDelay = '0s';
  animationName = 'none'; animationDuration = '0s'; animationTimingFunction = 'ease'; animationDelay = '0s'; animationIterationCount = '1';
  animationDirection = 'normal'; animationFillMode = 'none'; animationPlayState = 'running';
  appearance = 'none'; resize = 'none'; touchAction = 'auto'; scrollbarWidth = 'auto'; scrollBehavior = 'auto'; overscrollBehavior = 'auto';
  stopColor = 'black'; stopOpacity = 1; vectorEffect = 'none';
  columnCount: number | 'auto' = 'auto';
  containerType = 'normal'; containerName = 'none';
  // ---- inherited ----
  color = 'rgb(0, 0, 0)';
  fontFamily = "'Times New Roman'"; fontSize = 16; fontWeight = 400; fontStyle = 'normal'; fontStretch = 'normal'; fontVariantNumeric = 'normal'; fontVariantCaps = 'normal'; fontFeatureSettings = 'normal';
  lineHeight: 'normal' | { num: number } | number = 'normal';
  letterSpacing = 0; wordSpacing = 0; textAlign = 'start'; textIndent: Len = 0; textTransform = 'none';
  whiteSpaceCollapse = 'collapse'; textWrapMode = 'wrap'; textWrapStyle = 'auto';
  wordBreak = 'normal'; overflowWrap = 'normal'; hyphens = 'manual'; lineBreak = 'auto';
  listStyleType = 'disc'; listStylePosition = 'outside'; listStyleImage = 'none';
  pointerEvents = 'auto'; cursor = 'auto'; userSelect = 'auto'; visibility = 'visible';
  textShadow = 'none'; tabSize = 8; caretColor = 'auto'; accentColor = 'auto';
  borderCollapse = 'separate'; borderSpacingH = 0; borderSpacingV = 0;
  fill = 'black'; fillOpacity = 1; fillRule = 'nonzero'; stroke = 'none'; strokeWidth: Len = 1; strokeOpacity = 1;
  strokeLinecap = 'butt'; strokeLinejoin = 'miter'; strokeDasharray = 'none'; strokeDashoffset = 0; strokeMiterlimit = 4;
  textAnchor = 'start'; dominantBaseline = 'auto'; colorScheme = 'normal'; direction = 'ltr'; writingMode = 'horizontal-tb'; textRendering = 'auto';
  webkitTextFillColor = 'currentcolor'; webkitTextStrokeColor = 'currentcolor'; webkitTextStrokeWidth = 0;
  // custom properties (resolved)
  vars: Map<string, string> = EMPTY_VARS;
  // bookkeeping
  /** Raw specified values (after var substitution) for paint-time parsing and transitions. */
  specifiedKeys: string[] | null = null;
}
const EMPTY_VARS = new Map<string, string>();

export const INHERITED: (keyof ComputedStyle)[] = [
  'color', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariantNumeric', 'fontVariantCaps', 'fontFeatureSettings', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textAlign',
  'textIndent', 'textTransform', 'whiteSpaceCollapse', 'textWrapMode', 'textWrapStyle', 'wordBreak', 'overflowWrap', 'hyphens', 'lineBreak', 'listStyleType', 'listStylePosition', 'listStyleImage',
  'pointerEvents', 'cursor', 'userSelect', 'visibility', 'textShadow', 'tabSize', 'caretColor', 'accentColor', 'borderCollapse', 'borderSpacingH', 'borderSpacingV',
  'fill', 'fillOpacity', 'fillRule', 'stroke', 'strokeWidth', 'strokeOpacity', 'strokeLinecap', 'strokeLinejoin', 'strokeDasharray', 'strokeDashoffset', 'strokeMiterlimit',
  'textAnchor', 'colorScheme', 'direction', 'writingMode', 'textRendering', 'webkitTextFillColor', 'webkitTextStrokeColor', 'webkitTextStrokeWidth', 'dominantBaseline',
];

// CSS property name → ComputedStyle key
export const PROP_KEY: Record<string, keyof ComputedStyle> = {};
const camel = (s: string) => s.replace(/^-webkit-/, 'webkit-').replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
const ALL_LONGHANDS = [
  'display', 'position', 'top', 'right', 'bottom', 'left', 'float', 'clear', 'z-index', 'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height', 'box-sizing',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width', 'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius',
  'overflow-x', 'overflow-y', 'flex-direction', 'flex-wrap', 'flex-grow', 'flex-shrink', 'flex-basis', 'order', 'justify-content', 'align-items', 'align-self', 'align-content',
  'justify-items', 'justify-self', 'row-gap', 'column-gap', 'grid-template-columns', 'grid-template-rows', 'grid-auto-flow', 'grid-auto-rows', 'grid-auto-columns', 'grid-template-areas',
  'grid-column-start', 'grid-column-end', 'grid-row-start', 'grid-row-end', 'aspect-ratio', 'opacity', 'transform', 'translate', 'rotate', 'scale', 'transform-origin',
  'filter', 'backdrop-filter', 'box-shadow', 'isolation', 'mix-blend-mode', 'clip-path', 'contain', 'will-change', 'background-color', 'background-image', 'background-size',
  'background-position-x', 'background-position-y', 'background-repeat', 'background-clip', 'background-origin', 'background-attachment', 'mask-image',
  'mask-size', 'mask-position-x', 'mask-position-y', 'mask-repeat', 'mask-origin', 'mask-clip', 'mask-composite', 'backface-visibility', 'counter-reset', 'counter-increment', 'counter-set',
  'scroll-margin-top', 'scroll-margin-right', 'scroll-margin-bottom', 'scroll-margin-left', 'scroll-padding-top', 'scroll-padding-right', 'scroll-padding-bottom', 'scroll-padding-left',
  'outline-width', 'outline-style', 'outline-color', 'outline-offset', 'text-overflow', '-webkit-line-clamp', '-webkit-box-orient', 'vertical-align',
  'text-decoration-line', 'text-decoration-color', 'text-decoration-style', 'text-decoration-thickness', 'text-underline-offset', 'content', 'object-fit', 'object-position',
  'table-layout', 'transition-property', 'transition-duration', 'transition-timing-function', 'transition-delay', 'animation-name', 'animation-duration',
  'animation-timing-function', 'animation-delay', 'animation-iteration-count', 'animation-direction', 'animation-fill-mode', 'animation-play-state', 'appearance', 'resize',
  'touch-action', 'scrollbar-width', 'scroll-behavior', 'overscroll-behavior', 'stop-color', 'stop-opacity', 'vector-effect', 'column-count', 'container-type', 'container-name',
  'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'font-stretch', 'font-variant-numeric', 'font-variant-caps', 'font-feature-settings', 'line-height', 'letter-spacing', 'word-spacing', 'text-align', 'text-indent',
  'text-transform', 'white-space-collapse', 'text-wrap-mode', 'text-wrap-style', 'word-break', 'overflow-wrap', 'hyphens', 'line-break', 'list-style-type', 'list-style-position', 'list-style-image',
  'pointer-events', 'cursor', 'user-select', 'visibility', 'text-shadow', 'tab-size', 'caret-color', 'accent-color', 'border-collapse', 'border-spacing',
  'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-miterlimit',
  'text-anchor', 'dominant-baseline', 'color-scheme', 'direction', 'writing-mode', 'text-rendering', '-webkit-text-fill-color', '-webkit-text-stroke-color', '-webkit-text-stroke-width',
];
for (const p of ALL_LONGHANDS) PROP_KEY[p] = camel(p) as keyof ComputedStyle;
PROP_KEY['z-index'] = 'zIndex';
PROP_KEY['-webkit-line-clamp'] = 'lineClamp';
PROP_KEY['-webkit-box-orient'] = 'boxOrient';
PROP_KEY['-webkit-text-fill-color'] = 'webkitTextFillColor';
PROP_KEY['border-top-left-radius'] = 'rTL'; PROP_KEY['border-top-right-radius'] = 'rTR';
PROP_KEY['border-bottom-right-radius'] = 'rBR'; PROP_KEY['border-bottom-left-radius'] = 'rBL';
PROP_KEY['border-spacing'] = 'borderSpacingH';
export const INHERITED_PROPS = new Set(ALL_LONGHANDS.filter(p => INHERITED.includes(PROP_KEY[p])));
INHERITED_PROPS.add('border-spacing');

/** What `all` sets: every property but the ones that say how text is written, and custom properties. */
const RESETTABLE = ALL_LONGHANDS.filter(p => p !== 'direction' && p !== '-webkit-text-fill-color').concat('-webkit-text-fill-color');

// ---------------- shorthand expansion ----------------

const SIDES = ['top', 'right', 'bottom', 'left'];
function boxSides(v: string): [string, string, string, string] {
  const p = splitWS(v);
  const [a, b = a, c = a, d = b] = p;
  return [a, b, c, d];
}
const BORDER_STYLES = new Set(['none', 'hidden', 'dotted', 'dashed', 'solid', 'double', 'groove', 'ridge', 'inset', 'outset']);
function isLengthish(t: string) { return /^[+-]?(\d|\.\d)/.test(t) || /^(calc|min|max|clamp)\(/i.test(t) || t === 'thin' || t === 'medium' || t === 'thick'; }
function parseBorderParts(v: string): { w?: string; s?: string; c?: string } {
  const out: { w?: string; s?: string; c?: string } = {};
  for (const t of splitWS(v)) {
    const lt = t.toLowerCase();
    if (BORDER_STYLES.has(lt)) out.s = lt;
    else if (isLengthish(lt)) out.w = t;
    else out.c = t;
  }
  return out;
}

const LOGICAL: Record<string, string> = {
  'margin-inline-start': 'margin-left', 'margin-inline-end': 'margin-right', 'margin-block-start': 'margin-top', 'margin-block-end': 'margin-bottom',
  'padding-inline-start': 'padding-left', 'padding-inline-end': 'padding-right', 'padding-block-start': 'padding-top', 'padding-block-end': 'padding-bottom',
  'inset-inline-start': 'left', 'inset-inline-end': 'right', 'inset-block-start': 'top', 'inset-block-end': 'bottom',
  'border-inline-start-width': 'border-left-width', 'border-inline-end-width': 'border-right-width', 'border-block-start-width': 'border-top-width', 'border-block-end-width': 'border-bottom-width',
  'border-inline-start-style': 'border-left-style', 'border-inline-end-style': 'border-right-style', 'border-block-start-style': 'border-top-style', 'border-block-end-style': 'border-bottom-style',
  'border-inline-start-color': 'border-left-color', 'border-inline-end-color': 'border-right-color', 'border-block-start-color': 'border-top-color', 'border-block-end-color': 'border-bottom-color',
  'border-start-start-radius': 'border-top-left-radius', 'border-start-end-radius': 'border-top-right-radius', 'border-end-start-radius': 'border-bottom-left-radius', 'border-end-end-radius': 'border-bottom-right-radius',
  'inline-size': 'width', 'block-size': 'height', 'min-inline-size': 'min-width', 'min-block-size': 'min-height', 'max-inline-size': 'max-width', 'max-block-size': 'max-height',
  'word-wrap': 'overflow-wrap', 'grid-row-gap': 'row-gap', 'grid-column-gap': 'column-gap', '-webkit-box-sizing': 'box-sizing', '-webkit-user-select': 'user-select',
  '-webkit-backdrop-filter': 'backdrop-filter', '-webkit-appearance': 'appearance', '-webkit-mask-image': 'mask-image', '-webkit-transform': 'transform',
  '-webkit-box-flex': 'flex-grow', '-webkit-text-decoration-line': 'text-decoration-line', 'text-decoration-skip-ink': '', '-webkit-font-smoothing': '', '-moz-osx-font-smoothing': '',
  '-webkit-tap-highlight-color': '', '-webkit-text-size-adjust': '', 'text-size-adjust': '', '-webkit-overflow-scrolling': '', 'font-optical-sizing': '', 'font-variation-settings': '',
  'font-kerning': '', 'font-synthesis': '', 'tab-size': 'tab-size', '-moz-tab-size': 'tab-size', 'speak': '', 'forced-color-adjust': '', 'print-color-adjust': '', '-webkit-print-color-adjust': '',
  'overflow-anchor': '', 'content-visibility': '', 'contain-intrinsic-size': '', 'scroll-snap-type': '', 'scroll-snap-align': '',
  'overscroll-behavior-x': '', 'overscroll-behavior-y': 'overscroll-behavior', 'break-inside': '', 'page-break-inside': '', 'orphans': '', 'widows': '',
  'field-sizing': '', 'interpolate-size': '', 'scrollbar-color': '', 'scrollbar-gutter': '', 'unicode-bidi': '', 'text-decoration-skip': '', 'font-variant-ligatures': '',
  'transition-behavior': '', 'animation-composition': '', 'animation-timeline': '', 'animation-range-start': '', 'animation-range-end': '', '-webkit-mask-size': 'mask-size', '-webkit-mask-repeat': 'mask-repeat', '-webkit-mask-origin': 'mask-origin', '-webkit-mask-clip': 'mask-clip', 'mask-mode': '', '-webkit-mask-composite': 'mask-composite',
  'text-emphasis': '', 'image-rendering': '', 'shape-rendering': '', 'paint-order': '', 'zoom': '', 'translate-z': '', 'perspective': '', 'transform-style': '', '-webkit-backface-visibility': 'backface-visibility', 'outline-offset': 'outline-offset',
};

export type Expanded = [string, string][];

/** Expand one declaration into longhands. `value` must already have var() substituted. */
const expanded = new Map<string, Map<string, Expanded>>();
let expandedCount = 0;
/** A declaration's longhands (kept: the same few thousand declarations are used over and over). */
export function expand(name: string, value: string): Expanded {
  let m = expanded.get(name);
  if (!m) expanded.set(name, (m = new Map()));
  let e = m.get(value);
  if (!e) {
    if (++expandedCount > 30000) { expandedCount = 0; expanded.clear(); expanded.set(name, (m = new Map())); }
    m.set(value, (e = expandNew(name, value)));
  }
  return e;
}
function expandNew(name: string, value: string): Expanded {
  if (name in LOGICAL) { const n = LOGICAL[name]; return n ? [[n, value]] : []; }
  const v = value.trim();
  const lv = v.toLowerCase();
  const wide = lv === 'inherit' || lv === 'initial' || lv === 'unset' || lv === 'revert' || lv === 'revert-layer';
  const all = (names: string[]) => names.map(n => [n, v] as [string, string]);
  switch (name) {
    case 'margin': case 'padding': {
      if (wide) return all(SIDES.map(s => `${name}-${s}`));
      const [a, b, c, d] = boxSides(v); return [[`${name}-top`, a], [`${name}-right`, b], [`${name}-bottom`, c], [`${name}-left`, d]];
    }
    case 'inset': { if (wide) return all(SIDES); const [a, b, c, d] = boxSides(v); return [['top', a], ['right', b], ['bottom', c], ['left', d]]; }
    case 'margin-inline': case 'padding-inline': case 'inset-inline': {
      const base = name.replace('-inline', ''); const p = wide ? [v, v] : splitWS(v);
      const l = base === 'inset' ? 'left' : `${base}-left`, r = base === 'inset' ? 'right' : `${base}-right`;
      return [[l, p[0]], [r, p[1] ?? p[0]]];
    }
    case 'margin-block': case 'padding-block': case 'inset-block': {
      const base = name.replace('-block', ''); const p = wide ? [v, v] : splitWS(v);
      const t = base === 'inset' ? 'top' : `${base}-top`, b = base === 'inset' ? 'bottom' : `${base}-bottom`;
      return [[t, p[0]], [b, p[1] ?? p[0]]];
    }
    case 'border-width': case 'border-style': case 'border-color': {
      const kind = name.split('-')[1];
      if (wide) return all(SIDES.map(s => `border-${s}-${kind}`));
      const [a, b, c, d] = boxSides(v);
      return [[`border-top-${kind}`, a], [`border-right-${kind}`, b], [`border-bottom-${kind}`, c], [`border-left-${kind}`, d]];
    }
    case 'border-inline-width': case 'border-inline-style': case 'border-inline-color': case 'border-block-width': case 'border-block-style': case 'border-block-color': {
      const [, axis, kind] = name.split('-'); const p = wide ? [v, v] : splitWS(v);
      const sides = axis === 'inline' ? ['left', 'right'] : ['top', 'bottom'];
      return [[`border-${sides[0]}-${kind}`, p[0]], [`border-${sides[1]}-${kind}`, p[1] ?? p[0]]];
    }
    case 'border': case 'border-top': case 'border-right': case 'border-bottom': case 'border-left':
    case 'border-inline': case 'border-block': case 'border-inline-start': case 'border-inline-end': case 'border-block-start': case 'border-block-end': {
      const map: Record<string, string[]> = {
        border: SIDES, 'border-top': ['top'], 'border-right': ['right'], 'border-bottom': ['bottom'], 'border-left': ['left'],
        'border-inline': ['left', 'right'], 'border-block': ['top', 'bottom'], 'border-inline-start': ['left'], 'border-inline-end': ['right'], 'border-block-start': ['top'], 'border-block-end': ['bottom'],
      };
      const sides = map[name];
      if (wide) return sides.flatMap(s => [[`border-${s}-width`, v], [`border-${s}-style`, v], [`border-${s}-color`, v]] as [string, string][]);
      const p = parseBorderParts(v);
      return sides.flatMap(s => [[`border-${s}-width`, p.w ?? 'medium'], [`border-${s}-style`, p.s ?? 'none'], [`border-${s}-color`, p.c ?? 'currentcolor']] as [string, string][]);
    }
    case 'border-radius': {
      const corners = ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'];
      if (wide) return all(corners);
      const [h, vv] = splitSlash(v);
      const hs = boxSides(h); const vs = vv ? boxSides(vv) : hs;
      return corners.map((c, i) => [c, hs[i] === vs[i] ? hs[i] : `${hs[i]} ${vs[i]}`] as [string, string]);
    }
    case 'outline': {
      if (wide) return all(['outline-width', 'outline-style', 'outline-color']);
      const p = parseBorderParts(v);
      if (lv === 'none' || lv === '0') return [['outline-width', lv === '0' ? '0' : 'medium'], ['outline-style', 'none'], ['outline-color', 'currentcolor']];
      return [['outline-width', p.w ?? 'medium'], ['outline-style', p.s ?? (lv === 'auto' ? 'auto' : 'none')], ['outline-color', p.c ?? 'currentcolor']];
    }
    case 'overflow': { const p = wide ? [v] : splitWS(v); return [['overflow-x', p[0]], ['overflow-y', p[1] ?? p[0]]]; }
    case 'gap': case 'grid-gap': { const p = wide ? [v] : splitWS(v); return [['row-gap', p[0]], ['column-gap', p[1] ?? p[0]]]; }
    case 'flex': {
      if (wide) return all(['flex-grow', 'flex-shrink', 'flex-basis']);
      if (lv === 'none') return [['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']];
      if (lv === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']];
      const p = splitWS(v);
      let g = '1', s = '1', b = '0%';
      const nums = p.filter(t => /^[+-]?(\d+\.?\d*|\.\d+)$/.test(t));
      const other = p.filter(t => !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t));
      if (nums[0] !== undefined) g = nums[0];
      if (nums[1] !== undefined) s = nums[1];
      if (other[0] !== undefined) b = other[0];
      else if (nums.length === 3) b = nums[2];
      return [['flex-grow', g], ['flex-shrink', s], ['flex-basis', b]];
    }
    case 'flex-flow': {
      const out: Expanded = [];
      for (const t of splitWS(v)) { if (/wrap/.test(t)) out.push(['flex-wrap', t]); else out.push(['flex-direction', t]); }
      return out;
    }
    case 'place-items': { const p = splitWS(v); return [['align-items', p[0]], ['justify-items', p[1] ?? p[0]]]; }
    case 'place-content': { const p = splitWS(v); return [['align-content', p[0]], ['justify-content', p[1] ?? p[0]]]; }
    case 'place-self': { const p = splitWS(v); return [['align-self', p[0]], ['justify-self', p[1] ?? p[0]]]; }
    case 'grid-column': case 'grid-row': {
      if (wide) return all([`${name}-start`, `${name}-end`]);
      const [a, b] = splitSlashes(v);
      return [[`${name}-start`, a], [`${name}-end`, b ?? endOf(a)]];
    }
    case 'grid-area': {
      if (wide) return all(['grid-row-start', 'grid-column-start', 'grid-row-end', 'grid-column-end']);
      const p = splitSlashes(v), cs = p[1] ?? endOf(p[0]);
      return [['grid-row-start', p[0]], ['grid-column-start', cs], ['grid-row-end', p[2] ?? endOf(p[0])], ['grid-column-end', p[3] ?? endOf(cs)]];
    }
    case 'grid-template': return wide ? all(['grid-template-rows', 'grid-template-columns', 'grid-template-areas']) : expandGridTemplate(v);
    case 'grid': {
      const names = ['grid-template-rows', 'grid-template-columns', 'grid-template-areas', 'grid-auto-flow', 'grid-auto-rows', 'grid-auto-columns'];
      if (wide) return all(names);
      const reset: Expanded = [['grid-auto-flow', 'row'], ['grid-auto-rows', 'auto'], ['grid-auto-columns', 'auto']];
      if (!/\bauto-flow\b/.test(v)) return [...expandGridTemplate(v), ...reset];
      const [r, c = 'none'] = splitSlashes(v), dense = /\bdense\b/.test(v) ? ' dense' : '';
      const auto = (x: string) => x.replace(/\b(auto-flow|dense)\b/g, '').trim() || 'auto';
      return /auto-flow/.test(r)
        ? [['grid-template-rows', 'none'], ['grid-template-columns', c], ['grid-template-areas', 'none'], ['grid-auto-flow', `row${dense}`], ['grid-auto-rows', auto(r)], ['grid-auto-columns', 'auto']]
        : [['grid-template-rows', r], ['grid-template-columns', 'none'], ['grid-template-areas', 'none'], ['grid-auto-flow', `column${dense}`], ['grid-auto-rows', 'auto'], ['grid-auto-columns', auto(c)]];
    }
    case 'background': return expandBackground(v, wide);
    case 'background-position': {
      const layers = splitComma(v).map(l => { const p = splitWS(l); return bgPosXY(p); });
      return [['background-position-x', layers.map(l => l[0]).join(', ')], ['background-position-y', layers.map(l => l[1]).join(', ')]];
    }
    case 'font': return expandFont(v, wide);
    case 'text-decoration': {
      if (wide) return all(['text-decoration-line', 'text-decoration-style', 'text-decoration-color', 'text-decoration-thickness']);
      const lines: string[] = []; let style = 'solid', color = 'currentcolor', thick = 'auto';
      for (const t of splitWS(v)) {
        const lt = t.toLowerCase();
        if (['underline', 'overline', 'line-through', 'none', 'blink'].includes(lt)) lines.push(lt);
        else if (['solid', 'double', 'dotted', 'dashed', 'wavy'].includes(lt)) style = lt;
        else if (isLengthish(lt) || lt === 'from-font' || lt === 'auto') thick = t;
        else color = t;
      }
      return [['text-decoration-line', lines.length ? lines.join(' ') : 'none'], ['text-decoration-style', style], ['text-decoration-color', color], ['text-decoration-thickness', thick]];
    }
    case '-webkit-text-stroke': {
      if (wide) return all(['-webkit-text-stroke-width', '-webkit-text-stroke-color']);
      const p = parseBorderParts(v);
      return [['-webkit-text-stroke-width', p.w ?? '0px'], ['-webkit-text-stroke-color', p.c ?? 'currentcolor']];
    }
    case 'font-variant': {
      if (wide) return all(['font-variant-numeric', 'font-variant-caps']);
      const t = v.toLowerCase().split(/\s+/), caps = t.filter(k => /caps$|^unicase$/.test(k)), nums = t.filter(k => /nums$|fractions$|^(ordinal|slashed-zero)$/.test(k));
      return [['font-variant-caps', caps[0] ?? 'normal'], ['font-variant-numeric', nums.join(' ') || 'normal']];
    }
    case 'list-style': {
      if (wide) return all(['list-style-type', 'list-style-position', 'list-style-image']);
      let type = 'disc', pos = 'outside', img = 'none';
      for (const t of splitWS(v)) { const lt = t.toLowerCase(); if (lt === 'inside' || lt === 'outside') pos = lt; else if (lt.startsWith('url(')) img = t; else if (lt === 'none') type = 'none'; else type = t; }
      return [['list-style-type', type], ['list-style-position', pos], ['list-style-image', img]];
    }
    case 'white-space': {
      const map: Record<string, [string, string]> = { normal: ['collapse', 'wrap'], nowrap: ['collapse', 'nowrap'], pre: ['preserve', 'nowrap'], 'pre-wrap': ['preserve', 'wrap'], 'pre-line': ['preserve-breaks', 'wrap'], 'break-spaces': ['break-spaces', 'wrap'] };
      const m = map[lv]; if (!m) return wide ? all(['white-space-collapse', 'text-wrap-mode']) : [];
      return [['white-space-collapse', m[0]], ['text-wrap-mode', m[1]]];
    }
    case 'text-wrap': {
      if (lv === 'wrap' || lv === 'nowrap') return [['text-wrap-mode', lv], ['text-wrap-style', 'auto']];
      if (['balance', 'pretty', 'stable', 'auto'].includes(lv)) return [['text-wrap-mode', 'wrap'], ['text-wrap-style', lv]];
      return all(['text-wrap-mode', 'text-wrap-style']);
    }
    case 'transition': return expandList(v, wide, 'transition', ['property', 'duration', 'timing-function', 'delay']);
    case 'animation': return expandList(v, wide, 'animation', ['name', 'duration', 'timing-function', 'delay', 'iteration-count', 'direction', 'fill-mode', 'play-state']);
    case 'columns': return [['column-count', splitWS(v).find(t => /^\d+$/.test(t)) ?? 'auto']];
    case 'mask': case '-webkit-mask': {
      const names = ['mask-image', 'mask-size', 'mask-position-x', 'mask-position-y', 'mask-repeat', 'mask-origin', 'mask-clip', 'mask-composite'];
      if (wide) return all(names);
      const comp: string[] = [];
      // (each layer as a background layer, whose default origin is the border box, plus the keywords only masks have)
      const plain = splitComma(v).map(l => {
        let c = 'add';
        const t = splitWS(l).filter(x => { if (/^(add|subtract|intersect|exclude)$/i.test(x)) { c = x.toLowerCase(); return false; } return !/^(alpha|luminance|match-source|no-clip)$/i.test(x); });
        comp.push(c);
        return t.some(x => /^(border|padding|content)-box$/i.test(x)) ? t.join(' ') : `${t.join(' ')} border-box`;
      }).join(', ');
      const m = new Map(expandBackground(plain, false));
      const from = ['image', 'size', 'position-x', 'position-y', 'repeat', 'origin', 'clip'];
      return [...from.map((f, i) => [names[i], m.get(`background-${f}`)!] as [string, string]), ['mask-composite', comp.join(', ')]];
    }
    case 'mask-position': case '-webkit-mask-position': {
      const layers = splitComma(v).map(l => bgPosXY(splitWS(l)));
      return [['mask-position-x', layers.map(l => l[0]).join(', ')], ['mask-position-y', layers.map(l => l[1]).join(', ')]];
    }
    case 'scroll-margin': case 'scroll-padding': { const p = wide ? [v, v, v, v] : boxSides(v); return SIDES.map((x, i) => [`${name}-${x}`, p[i]] as [string, string]); }
    case 'scroll-margin-block': case 'scroll-padding-block': case 'scroll-margin-inline': case 'scroll-padding-inline': {
      const p = splitWS(v), base = name.slice(0, name.lastIndexOf('-')), [a, b] = name.endsWith('block') ? ['top', 'bottom'] : ['left', 'right'];
      return [[`${base}-${a}`, p[0]], [`${base}-${b}`, p[1] ?? p[0]]];
    }
    case 'all': return RESETTABLE.map(n => [n, v] as [string, string]);
    case 'line-clamp': return [['-webkit-line-clamp', v]];
    case 'container': { if (wide) return all(['container-name', 'container-type']); const [n, t] = splitSlash(v); return [['container-name', n], ['container-type', t ?? 'normal']]; }
    case 'scroll-snap-type': case 'text-emphasis': return [];
  }
  return [[name, v]];
}

/** `a / b / c` at the top level, trimmed. */
function splitSlashes(v: string): string[] {
  const out: string[] = []; let d = 0, q = '', cur = '';
  for (const c of v) {
    if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '(' || c === '[') d++; else if (c === ')' || c === ']') d--;
    else if (c === '/' && !d) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}
/** What an omitted end line is: the same name, or auto. */
const endOf = (start: string) => (/^[a-z_-]/i.test(start) && !/^(auto|span\b)/i.test(start) && !/\s/.test(start) ? start : 'auto');
/** `grid-template`, with or without its rows given as strings of area names. */
function expandGridTemplate(v: string): Expanded {
  const [rows, cols = 'none'] = splitSlashes(v);
  if (!/["']/.test(rows)) return [['grid-template-rows', rows], ['grid-template-columns', cols], ['grid-template-areas', 'none']];
  const areas: string[] = [], sizes: string[] = [];
  let open = false; // a row whose size was not given yet
  for (const t of rows.match(/"[^"]*"|'[^']*'|\[[^\]]*\]|[^\s"'[(]+\([^)]*\)|[^\s"'[]+/g) ?? []) {
    if (/^["']/.test(t)) { if (open) sizes.push('auto'); areas.push(t); open = true; } else if (t[0] === '[') { if (open) { sizes.push('auto'); open = false; } sizes.push(t); } else { sizes.push(t); open = false; }
  }
  if (open) sizes.push('auto');
  return [['grid-template-rows', sizes.join(' ')], ['grid-template-columns', cols], ['grid-template-areas', areas.join(' ')]];
}

function bgPosXY(p: string[]): [string, string] {
  if (p.length === 0) return ['0%', '0%'];
  if (p.length === 1) {
    const t = p[0].toLowerCase();
    if (t === 'top' || t === 'bottom') return ['center', t];
    if (t === 'center') return ['center', 'center'];
    return [p[0], 'center'];
  }
  let [x, y] = p;
  if (['top', 'bottom'].includes(x.toLowerCase()) || ['left', 'right'].includes(y.toLowerCase())) [x, y] = [y, x];
  if (p.length >= 3) {
    // edge offsets: "right 10px top 20px"
    const xs: string[] = [], ys: string[] = [];
    let cur = '';
    for (const t of p) { const lt = t.toLowerCase(); if (['left', 'right'].includes(lt)) cur = 'x'; else if (['top', 'bottom'].includes(lt)) cur = 'y'; (cur === 'y' ? ys : xs).push(t); }
    return [xs.join(' ') || 'center', ys.join(' ') || 'center'];
  }
  return [x, y];
}

function expandBackground(v: string, wide: boolean): Expanded {
  const names = ['background-color', 'background-image', 'background-size', 'background-position-x', 'background-position-y', 'background-repeat', 'background-clip', 'background-origin', 'background-attachment'];
  if (wide) return names.map(n => [n, v]);
  const layers = splitComma(v);
  const imgs: string[] = [], sizes: string[] = [], px: string[] = [], py: string[] = [], reps: string[] = [], clips: string[] = [], origins: string[] = [];
  let color = 'transparent';
  layers.forEach((layer, li) => {
    let img = 'none', size = 'auto', rep = 'repeat', clip = 'border-box', origin = 'padding-box';
    const pos: string[] = [];
    const toks = splitWS(layer);
    const boxes: string[] = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i]; const lt = t.toLowerCase();
      if (/^(url|linear-gradient|radial-gradient|conic-gradient|repeating-linear-gradient|repeating-radial-gradient|repeating-conic-gradient|image-set|-webkit-linear-gradient|-webkit-radial-gradient)\(/i.test(t) || lt === 'none') img = t;
      else if (['repeat', 'no-repeat', 'repeat-x', 'repeat-y', 'space', 'round'].includes(lt)) rep = toks[i + 1] && ['repeat', 'no-repeat', 'space', 'round'].includes(toks[i + 1].toLowerCase()) ? `${t} ${toks[++i]}` : t;
      else if (['border-box', 'padding-box', 'content-box', 'text'].includes(lt)) boxes.push(lt);
      else if (['scroll', 'fixed', 'local'].includes(lt)) { /* (always scrolls with the page) */ }
      else if (t === '/') {
        const s: string[] = [];
        while (toks[i + 1] && (isLengthish(toks[i + 1]) || /^(auto|cover|contain|\d.*%)$/i.test(toks[i + 1])) && s.length < 2) s.push(toks[++i]);
        size = s.join(' ');
      } else if (splitSlash(t).length > 1 && !/^url/i.test(t)) {
        const [a, b] = splitSlash(t);
        if (a) pos.push(a);
        const s: string[] = [b];
        while (toks[i + 1] && (isLengthish(toks[i + 1]) || /^(auto|cover|contain)$/i.test(toks[i + 1])) && s.length < 2) s.push(toks[++i]);
        size = s.filter(Boolean).join(' ');
      } else if (isLengthish(lt) || /%$/.test(lt) || ['left', 'right', 'top', 'bottom', 'center'].includes(lt)) pos.push(t);
      else if (li === layers.length - 1) color = t;
    }
    if (boxes[0]) { origin = boxes[0]; clip = boxes[1] ?? boxes[0]; }
    const [x, y] = bgPosXY(pos);
    imgs.push(img); sizes.push(size); px.push(x); py.push(y); reps.push(rep); clips.push(clip); origins.push(origin);
  });
  return [['background-color', color], ['background-image', imgs.join(', ')], ['background-size', sizes.join(', ')], ['background-position-x', px.join(', ')], ['background-position-y', py.join(', ')],
    ['background-repeat', reps.join(', ')], ['background-clip', clips.join(', ')], ['background-origin', origins.join(', ')]];
}

const SYSTEM_FONTS = new Set(['caption', 'icon', 'menu', 'message-box', 'small-caption', 'status-bar', '-webkit-small-control', '-webkit-control']);
function expandFont(v: string, wide: boolean): Expanded {
  const names = ['font-style', 'font-weight', 'font-stretch', 'font-size', 'line-height', 'font-family'];
  if (wide) return names.map(n => [n, v]);
  if (SYSTEM_FONTS.has(v.toLowerCase())) return [['font-style', 'normal'], ['font-weight', '400'], ['font-size', '13.3333px'], ['line-height', 'normal'], ['font-family', 'system-ui']];
  const toks = splitWS(v);
  let style = 'normal', weight = 'normal', stretch = 'normal', size = 'medium', lh = 'normal';
  let i = 0;
  for (; i < toks.length; i++) {
    const t = toks[i]; const lt = t.toLowerCase();
    if (lt === 'italic' || lt === 'oblique') style = lt;
    else if (lt === 'bold' || lt === 'bolder' || lt === 'lighter' || /^\d{3}$/.test(lt)) weight = lt;
    else if (lt === 'normal' || lt === 'small-caps') continue;
    else if (['condensed', 'expanded', 'semi-condensed', 'semi-expanded', 'ultra-condensed', 'extra-condensed', 'ultra-expanded', 'extra-expanded'].includes(lt)) stretch = lt;
    else break;
  }
  const sizeTok = toks[i] ?? 'medium';
  if (sizeTok.includes('/')) { const [a, b] = sizeTok.split('/'); size = a; if (b) lh = b; else { lh = toks[i + 1] ?? 'normal'; i++; } }
  else { size = sizeTok; if (toks[i + 1] === '/') { lh = toks[i + 2]; i += 2; } else if (toks[i + 1]?.startsWith('/')) { lh = toks[i + 1].slice(1); i++; } }
  const family = toks.slice(i + 1).join(' ') || 'serif';
  return [['font-style', style], ['font-weight', weight], ['font-stretch', stretch], ['font-size', size], ['line-height', lh], ['font-family', family]];
}

function expandList(v: string, wide: boolean, prefix: string, parts: string[]): Expanded {
  if (wide) return parts.map(p => [`${prefix}-${p}`, v]);
  const items = splitComma(v);
  const cols: string[][] = parts.map(() => []);
  for (const it of items) {
    const toks = splitWS(it);
    const vals: Record<string, string> = {};
    let timeIdx = 0;
    for (const t of toks) {
      const lt = t.toLowerCase();
      if (/^[+-]?(\d+\.?\d*|\.\d+)m?s$/.test(lt)) { if (timeIdx === 0) vals.duration = t; else vals.delay = t; timeIdx++; }
      else if (/^(ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/.test(lt) || /^(cubic-bezier|steps|linear)\(/.test(lt)) vals['timing-function'] = t;
      else if (prefix === 'animation' && (/^\d+(\.\d+)?$/.test(lt) || lt === 'infinite')) vals['iteration-count'] = t;
      else if (prefix === 'animation' && ['normal', 'reverse', 'alternate', 'alternate-reverse'].includes(lt)) vals.direction = t;
      else if (prefix === 'animation' && ['none', 'forwards', 'backwards', 'both'].includes(lt) && vals.name !== undefined) vals['fill-mode'] = t;
      else if (prefix === 'animation' && ['running', 'paused'].includes(lt)) vals['play-state'] = t;
      else if (prefix === 'transition' && (lt === 'allow-discrete' || lt === 'normal')) continue;
      else vals[prefix === 'transition' ? 'property' : 'name'] = t;
    }
    const defaults: Record<string, string> = { property: 'all', name: 'none', duration: '0s', 'timing-function': 'ease', delay: '0s', 'iteration-count': '1', direction: 'normal', 'fill-mode': 'none', 'play-state': 'running' };
    parts.forEach((p, k) => cols[k].push(vals[p] ?? defaults[p]));
  }
  return parts.map((p, k) => [`${prefix}-${p}`, cols[k].join(', ')]);
}

// ---------------- value parsing into ComputedStyle ----------------

export interface ComputeEnv {
  ctx: LenCtx;
  parent: ComputedStyle | null;
  isRoot: boolean;
}

function len(v: string, ctx: LenCtx): Len | null { return parseLen(v, ctx); }
function sizeVal(v: string, ctx: LenCtx): SizeVal | null {
  const lv = v.toLowerCase();
  if (lv === 'auto' || lv === 'none' || lv === 'min-content' || lv === 'max-content' || lv === 'fit-content') return lv as SizeVal;
  if (lv === '-webkit-fill-available' || lv === 'stretch') return 'stretch';
  if (lv.startsWith('fit-content(')) { const l = len(v.slice(12, -1), ctx); return l == null ? null : { fitContent: l }; }
  return len(v, ctx);
}
function lineWidth(v: string, ctx: LenCtx): number | null {
  const lv = v.toLowerCase();
  if (lv === 'thin') return 1; if (lv === 'medium') return 3; if (lv === 'thick') return 5;
  const l = len(v, ctx);
  if (typeof l !== 'number') return null;
  // (at least a device pixel, and whole ones)
  const u = pixel();
  if (l > 0 && l < u) return u;
  return Math.floor(l / u + 1e-6) * u;
}

const FONT_SIZE_KW: Record<string, number> = { 'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48 };

/** Apply one longhand value to `cs`. Returns false if invalid (caller treats as unset). */
export function applyLonghand(cs: ComputedStyle, name: string, v: string, env: ComputeEnv): boolean {
  const ctx = env.ctx;
  const lv = v.toLowerCase();
  const key = PROP_KEY[name];
  if (!key) return true; // unsupported property: ignore
  const P = cs as unknown as Record<string, unknown>;
  switch (name) {
    case 'display': {
      const map: Record<string, string> = { 'block flow': 'block', 'inline flow': 'inline', 'inline flow-root': 'inline-block', 'block flex': 'flex', 'inline flex': 'inline-flex', 'block grid': 'grid', 'inline grid': 'inline-grid', 'block flow-root': 'flow-root', 'inline-list-item': 'list-item' };
      P.display = map[lv] ?? lv; return true;
    }
    case 'top': case 'right': case 'bottom': case 'left': case 'margin-top': case 'margin-right': case 'margin-bottom': case 'margin-left': {
      if (lv === 'auto') { P[key] = 'auto'; return true; }
      const l = len(v, ctx); if (l == null) return false; P[key] = l; return true;
    }
    case 'padding-top': case 'padding-right': case 'padding-bottom': case 'padding-left': case 'text-indent': {
      const l = len(splitWS(v)[0] ?? v, ctx); if (l == null) return false; P[key] = l; return true;
    }
    case 'width': case 'height': case 'min-width': case 'min-height': case 'max-width': case 'max-height': case 'flex-basis': {
      if (name === 'flex-basis' && lv === 'content') { P[key] = 'content'; return true; }
      const s = sizeVal(v, ctx); if (s == null) return false; P[key] = s; return true;
    }
    case 'border-top-width': case 'border-right-width': case 'border-bottom-width': case 'border-left-width': case 'outline-width': {
      const w = lineWidth(v, ctx); if (w == null) return false; P[key] = w; return true;
    }
    case 'scroll-margin-top': case 'scroll-margin-right': case 'scroll-margin-bottom': case 'scroll-margin-left':
    case 'scroll-padding-top': case 'scroll-padding-right': case 'scroll-padding-bottom': case 'scroll-padding-left': {
      if (lv === 'auto') { P[key] = 'auto'; return true; }
      const l = len(v, ctx); if (l == null) return false; P[key] = l; return true;
    }
    case 'outline-offset': { const l = len(v, ctx); if (typeof l !== 'number') return false; P[key] = l; return true; }
    case 'border-top-left-radius': case 'border-top-right-radius': case 'border-bottom-right-radius': case 'border-bottom-left-radius': {
      const p = splitWS(v); const a = len(p[0], ctx); const b = p[1] ? len(p[1], ctx) : a;
      if (a == null || b == null) return false; P[key] = [a, b]; return true;
    }
    case 'z-index': { if (lv === 'auto') { P[key] = 'auto'; return true; } const n = parseNumber(v, ctx); if (n == null) return false; P[key] = Math.round(n); return true; }
    case 'flex-grow': case 'flex-shrink': case 'order': case 'opacity': case 'fill-opacity': case 'stroke-opacity': case 'stop-opacity': case 'stroke-miterlimit': {
      let n = parseNumber(v, ctx);
      if (n == null && /%$/.test(v)) n = parseFloat(v) / 100;
      if (n == null) return false;
      if (name.endsWith('opacity')) n = Math.max(0, Math.min(1, n));
      P[key] = n; return true;
    }
    case 'row-gap': case 'column-gap': { if (lv === 'normal') { P[key] = 'normal'; return true; } const l = len(v, ctx); if (l == null) return false; P[key] = l; return true; }
    case 'aspect-ratio': {
      if (lv === 'auto') { cs.aspectRatio = null; cs.aspectAuto = true; return true; }
      const auto = /\bauto\b/.test(lv); const rest = lv.replace(/\bauto\b/, '').trim();
      const [a, b] = splitSlash(rest); const na = parseNumber(a), nb = b ? parseNumber(b) : 1;
      if (na == null || nb == null || nb === 0) return false; cs.aspectRatio = na / nb; cs.aspectAuto = auto; return true;
    }
    case '-webkit-line-clamp': { if (lv === 'none') { cs.lineClamp = null; return true; } const n = parseNumber(v); if (n == null) return false; cs.lineClamp = n; return true; }
    case 'vertical-align': {
      if (/^[a-z-]+$/.test(lv)) { cs.verticalAlign = lv; return true; }
      const l = len(v, ctx); if (l == null) return false; cs.verticalAlign = l; return true;
    }
    case 'text-decoration-thickness': case 'text-underline-offset': {
      if (lv === 'auto' || lv === 'from-font') { P[key] = lv; return true; }
      const l = len(v, ctx); if (l == null) return false; P[key] = l; return true;
    }
    case 'font-size': {
      const parentSize = env.parent ? env.parent.fontSize : 16;
      let px: number | null = null;
      if (lv in FONT_SIZE_KW) px = FONT_SIZE_KW[lv];
      else if (lv === 'smaller') px = parentSize / 1.2;
      else if (lv === 'larger') px = parentSize * 1.2;
      else {
        const l = parseLen(v, { ...ctx, fontSize: parentSize });
        if (l == null) return false;
        px = typeof l === 'number' ? l : 'fn' in l ? l.fn(parentSize) : l.px + (l.pct * parentSize) / 100;
      }
      cs.fontSize = Math.max(0, px); return true;
    }
    case 'font-weight': {
      const pw = env.parent ? env.parent.fontWeight : 400;
      if (lv === 'normal') cs.fontWeight = 400;
      else if (lv === 'bold') cs.fontWeight = 700;
      else if (lv === 'bolder') cs.fontWeight = pw < 350 ? 400 : pw < 550 ? 700 : 900;
      else if (lv === 'lighter') cs.fontWeight = pw < 550 ? 100 : pw < 750 ? 400 : 700;
      else { const n = parseNumber(v); if (n == null) return false; cs.fontWeight = n; }
      return true;
    }
    case 'line-height': {
      if (lv === 'normal') { cs.lineHeight = 'normal'; return true; }
      const n = parseNumber(v, ctx);
      if (n != null && /^[\d.+-]|^calc/.test(lv) && !/[a-z%]$/.test(lv.replace(/\)$/, ''))) { cs.lineHeight = { num: n }; return true; }
      const l = parseLen(v, ctx); if (l == null) return false;
      cs.lineHeight = typeof l === 'number' ? l : 'fn' in l ? l.fn(cs.fontSize) : l.px + (l.pct * cs.fontSize) / 100; return true;
    }
    case 'letter-spacing': case 'word-spacing': {
      if (lv === 'normal') { P[key] = 0; return true; }
      const l = len(v, ctx); if (l == null) return false;
      P[key] = typeof l === 'number' ? l : 'fn' in l ? l.fn(cs.fontSize) : l.px + (l.pct * cs.fontSize) / 100; return true;
    }
    case 'tab-size': { const n = parseNumber(v); if (n != null) { cs.tabSize = n; return true; } return true; }
    case 'stroke-width': { const l = parseLen(v, ctx, true); if (l == null) return false; cs.strokeWidth = l; return true; }
    case 'stroke-dashoffset': { const l = parseLen(v, ctx, true); if (typeof l !== 'number') return false; cs.strokeDashoffset = l; return true; }
    case '-webkit-text-stroke-width': { const l = len(v === 'thin' ? '1px' : v === 'medium' ? '3px' : v === 'thick' ? '5px' : v, ctx); if (typeof l !== 'number') return false; cs.webkitTextStrokeWidth = l; return true; }
    case 'border-spacing': {
      const p = splitWS(v); const a = len(p[0], ctx); const b = p[1] ? len(p[1], ctx) : a;
      if (typeof a !== 'number' || typeof b !== 'number') return false; cs.borderSpacingH = a; cs.borderSpacingV = b; return true;
    }
    case 'column-count': { cs.columnCount = lv === 'auto' ? 'auto' : (parseNumber(v) ?? 'auto'); return true; }
    case 'font-family': cs.fontFamily = v; return true;
    case 'content': case 'grid-template-areas': case 'transform': case 'filter': case 'backdrop-filter': case 'box-shadow': case 'text-shadow': case 'background-image': case 'mask-image': case 'clip-path':
    case 'grid-template-columns': case 'grid-template-rows': case 'grid-auto-rows': case 'grid-auto-columns': case 'stroke-dasharray': case 'font-feature-settings': case 'font-variant-numeric':
    case 'translate': case 'rotate': case 'scale': case 'transform-origin': case 'background-size': case 'background-position-x': case 'background-position-y': case 'animation-name': case 'mask-size': case 'mask-position-x': case 'mask-position-y':
    case 'counter-reset': case 'counter-increment': case 'counter-set': case 'grid-column-start': case 'grid-column-end': case 'grid-row-start': case 'grid-row-end': case 'list-style-image': case 'will-change':
      P[key] = v; return true;
    case 'container-name': cs.containerName = v; return true;
    case 'color': case 'background-color': case 'border-top-color': case 'border-right-color': case 'border-bottom-color': case 'border-left-color': case 'outline-color':
    case 'text-decoration-color': case 'caret-color': case 'accent-color': case 'fill': case 'stroke': case 'stop-color': case '-webkit-text-fill-color': case '-webkit-text-stroke-color':
      P[key] = normColor(v); return true;
    default:
      P[key] = lv; return true;
  }
}

const SYSTEM_COLORS = new Set(['accentcolor', 'accentcolortext', 'activetext', 'buttonborder', 'buttonface', 'buttontext', 'canvas', 'canvastext', 'field', 'fieldtext', 'graytext', 'highlight', 'highlighttext', 'linktext', 'mark', 'marktext', 'selecteditem', 'selecteditemtext', 'visitedtext', 'threedface', 'activeborder', 'inactiveborder', 'windowtext', 'window', 'background']);
const systemColors = new Map<string, string>();
/** A system colour as the browser has it, in the light or dark colour scheme. */
function systemColor(name: string, dark: boolean): string {
  const k = `${name}|${dark}`;
  let c = systemColors.get(k);
  if (c === undefined) {
    const e = document.createElement('i');
    e.style.cssText = `display:none;color-scheme:only ${dark ? 'dark' : 'light'};color:${name}`;
    viewRoot().append(e);
    c = getComputedStyle(e).color || 'rgb(0, 0, 0)';
    e.remove();
    systemColors.set(k, c);
  }
  return c;
}

/** Colours are kept as written, except keywords; those that depend on the colour scheme are resolved by finalizeStyle. */
export function normColor(v: string): string {
  const lv = v.trim();
  return /^currentcolor$/i.test(lv) ? 'currentcolor' : lv;
}
const mqDark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
/** Is an element with this `color-scheme` shown in the dark one? */
export function usesDark(scheme: string): boolean {
  if (!scheme.includes('dark')) return false;
  return !/\blight\b/.test(scheme) || !!mqDark?.matches;
}
const COLOR_KEYS = ['color', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'textDecorationColor', 'backgroundColor', 'caretColor', 'accentColor', 'fill', 'stroke', 'stopColor', 'webkitTextFillColor'] as const;
const PAINT_KEYS = ['backgroundImage', 'boxShadow', 'textShadow', 'filter', 'maskImage'] as const;
function pickScheme(v: string, dark: boolean): string {
  for (let i = v.toLowerCase().indexOf('light-dark('); i >= 0; i = v.toLowerCase().indexOf('light-dark(')) {
    let d = 0, j = i + 10;
    for (; j < v.length; j++) { if (v[j] === '(') d++; else if (v[j] === ')' && --d === 0) break; }
    const p = splitComma(v.slice(i + 11, j));
    v = v.slice(0, i) + (dark ? p[1] ?? p[0] : p[0]).trim() + v.slice(j + 1);
  }
  return v;
}

/** Final fix-ups once all longhands are applied. */
export function finalizeStyle(cs: ComputedStyle, env: ComputeEnv, parentDisplay: string | null) {
  // border widths are zero when style is none/hidden
  if (cs.borderTopStyle === 'none' || cs.borderTopStyle === 'hidden') cs.borderTopWidth = 0;
  if (cs.borderRightStyle === 'none' || cs.borderRightStyle === 'hidden') cs.borderRightWidth = 0;
  if (cs.borderBottomStyle === 'none' || cs.borderBottomStyle === 'hidden') cs.borderBottomWidth = 0;
  if (cs.borderLeftStyle === 'none' || cs.borderLeftStyle === 'hidden') cs.borderLeftWidth = 0;
  if (cs.outlineStyle === 'none') cs.outlineWidth = 0;
  // what depends on the colour scheme
  const S = cs as unknown as Record<string, string>;
  for (const k of COLOR_KEYS) {
    let v = S[k];
    if (v.charCodeAt(0) === 35 || v === 'currentcolor') continue; // (# or already done)
    if (/light-dark\(/i.test(v)) v = pickScheme(v, usesDark(cs.colorScheme));
    const lv = v.toLowerCase();
    if (SYSTEM_COLORS.has(lv)) v = systemColor(lv, usesDark(cs.colorScheme));
    if (v !== S[k]) S[k] = normColor(v);
  }
  for (const k of PAINT_KEYS) if (S[k] !== 'none' && /light-dark\(/i.test(S[k])) S[k] = pickScheme(S[k], usesDark(cs.colorScheme));
  // currentcolor
  const c = cs.color;
  if (cs.borderTopColor === 'currentcolor') cs.borderTopColor = c;
  if (cs.borderRightColor === 'currentcolor') cs.borderRightColor = c;
  if (cs.borderBottomColor === 'currentcolor') cs.borderBottomColor = c;
  if (cs.borderLeftColor === 'currentcolor') cs.borderLeftColor = c;
  if (cs.outlineColor === 'currentcolor') cs.outlineColor = c;
  if (cs.textDecorationColor === 'currentcolor') cs.textDecorationColor = c;
  if (cs.backgroundColor === 'currentcolor') cs.backgroundColor = c;
  // fill, stroke and -webkit-text-fill-color are inherited: currentcolor stays a keyword and is resolved at paint time.
  if (cs.stopColor === 'currentcolor') cs.stopColor = c;
  for (const k of ['borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor', 'outlineColor', 'textDecorationColor', 'backgroundColor'] as const) {
    if (cs[k].includes('currentcolor')) (cs as unknown as Record<string, string>)[k] = cs[k].replace(/currentcolor/gi, c);
  }
  // overflow: visible/clip combos
  if (cs.overflowX !== cs.overflowY) {
    if ((cs.overflowX === 'visible' || cs.overflowX === 'clip') && cs.overflowY !== 'visible' && cs.overflowY !== 'clip') cs.overflowX = 'auto';
    if ((cs.overflowY === 'visible' || cs.overflowY === 'clip') && cs.overflowX !== 'visible' && cs.overflowX !== 'clip') cs.overflowY = 'auto';
  }
  // blockification
  const d = cs.display;
  const pd = parentDisplay;
  const blockify = env.isRoot || cs.position === 'absolute' || cs.position === 'fixed' || (cs.float !== 'none') ||
    (pd != null && (pd === 'flex' || pd === 'inline-flex' || pd === 'grid' || pd === 'inline-grid'));
  if (blockify) {
    if (cs.position === 'absolute' || cs.position === 'fixed') cs.float = 'none';
    const map: Record<string, string> = { inline: 'block', 'inline-block': 'block', 'inline-flex': 'flex', 'inline-grid': 'grid', 'inline-table': 'table', 'table-row': 'block', 'table-cell': 'block', 'table-row-group': 'block', 'table-caption': 'block', 'table-header-group': 'block', 'table-footer-group': 'block' };
    if (d in map && !(d.startsWith('table') && pd != null && !(pd === 'flex' || pd === 'inline-flex' || pd === 'grid' || pd === 'inline-grid') && !env.isRoot && cs.position !== 'absolute' && cs.position !== 'fixed' && cs.float === 'none')) cs.display = map[d];
  }
  // (only such a box counts its lines)
  const stacked = (d === '-webkit-box' || d === '-webkit-inline-box') && cs.boxOrient === 'vertical';
  if (!stacked) cs.lineClamp = null;
  if (d === '-webkit-box') cs.display = stacked ? 'flow-root' : 'flex';
  else if (d === '-webkit-inline-box') cs.display = blockify ? (stacked ? 'flow-root' : 'flex') : stacked ? 'inline-block' : 'inline-flex';
}

export function substituteAll(v: string, lookup: (n: string) => string | undefined): string | null {
  const s = substituteVars(v, lookup);
  return s == null ? null : substituteEnv(s);
}
