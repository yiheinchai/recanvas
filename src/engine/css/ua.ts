// The browser's default styles, for drawn elements: the HTML standard's rendering section, with the values browsers use.
import { viewRoot } from '../host';
export const UA_CSS = `
html, address, blockquote, body, center, dialog, div, figure, figcaption, footer, form, header, hr, legend, listing, main, p, plaintext, pre, search, xmp,
article, aside, h1, h2, h3, h4, h5, h6, hgroup, nav, section, dl, dt, dd, ul, ol, menu, dir, details, summary, fieldset, optgroup, frameset, frame { display: block }
html { color: canvastext; font-family: 'Times New Roman'; font-size: 16px; line-height: normal }
li { display: list-item }
head, script, style, title, meta, link, template, noscript, datalist, param, area, base, basefont, option, [hidden] { display: none }
body { margin: 8px }
table { display: table; border-collapse: separate; border-spacing: 2px; box-sizing: border-box; text-indent: initial; border-color: gray }
thead { display: table-header-group; vertical-align: middle }
tbody { display: table-row-group; vertical-align: middle }
tfoot { display: table-footer-group; vertical-align: middle }
tr { display: table-row; vertical-align: inherit }
td, th { display: table-cell; vertical-align: inherit; padding: 1px }
th { font-weight: bold; text-align: -webkit-center }
caption { display: table-caption; text-align: center }
col { display: table-column } colgroup { display: table-column-group }
b, strong { font-weight: bold }
i, em, cite, var, dfn, address { font-style: italic }
small { font-size: smaller }
sub { vertical-align: sub; font-size: smaller }
sup { vertical-align: super; font-size: smaller }
code, kbd, samp, pre, tt { font-family: monospace }
pre, xmp, plaintext, listing { white-space: pre; margin: 1em 0 }
h1 { font-size: 2em; margin: .67em 0; font-weight: bold }
h2 { font-size: 1.5em; margin: .83em 0; font-weight: bold }
h3 { font-size: 1.17em; margin: 1em 0; font-weight: bold }
h4 { margin: 1.33em 0; font-weight: bold }
h5 { font-size: .83em; margin: 1.67em 0; font-weight: bold }
h6 { font-size: .67em; margin: 2.33em 0; font-weight: bold }
p, blockquote, figure, dl { margin: 1em 0 }
blockquote, figure { margin-left: 40px; margin-right: 40px }
dd { margin-left: 40px }
ul, ol, menu, dir { margin: 1em 0; padding-left: 40px }
ul { list-style-type: disc }
ol { list-style-type: decimal }
ul ul, ol ul { list-style-type: circle }
ul ul ul, ul ol ul, ol ul ul, ol ol ul { list-style-type: square }
ul ul, ul ol, ol ul, ol ol { margin-top: 0; margin-bottom: 0 }
a:any-link { color: #0000ee; text-decoration: underline; cursor: pointer }
u, ins { text-decoration: underline }
s, strike, del { text-decoration: line-through }
mark { background-color: yellow; color: black }
hr { border: 1px inset; margin: .5em auto; color: gray; overflow: hidden }
center { text-align: center }
input, textarea, select, button { appearance: auto; margin: 0; font: 400 13.3333px Arial; letter-spacing: normal; word-spacing: normal; text-transform: none; text-indent: 0; text-shadow: none; text-align: start; color: fieldtext }
input { display: inline-block; padding: 1px 2px; border: 2px inset light-dark(#767676, #858585); background-color: field; cursor: text; line-height: normal }
input[type="hidden"] { display: none }
input[type="checkbox"], input[type="radio"] { padding: 0; border: initial; margin: 3px 3px 3px 4px; background-color: initial; cursor: default; box-sizing: border-box }
input[type="radio"] { margin: 3px 3px 0 5px }
input[type="range"] { padding: initial; border: initial; background-color: initial; margin: 2px; cursor: default }
input[type="date"], input[type="time"], input[type="datetime-local"], input[type="month"], input[type="week"] { font-family: monospace; padding: 0 1px }
input[type="file"] { padding: initial; border: initial; background-color: initial; cursor: default }
input[type="button"], input[type="submit"], input[type="reset"] { cursor: default; text-align: center }
textarea { display: inline-block; padding: 2px; border: 1px solid light-dark(#767676, #858585); background-color: field; white-space: pre-wrap; overflow-wrap: break-word; resize: auto; overflow: auto; cursor: text; font-family: monospace }
select { display: inline-block; box-sizing: border-box; border: 1px solid light-dark(#767676, #858585); border-radius: 0; background-color: field; cursor: default; white-space: pre; padding: 0 }
button { display: inline-block; text-align: center; padding: 1px 6px; border: 2px outset buttonborder; background-color: light-dark(#efefef, #6b6b6b); color: light-dark(#000, #fff); cursor: default; box-sizing: border-box }
input:disabled, textarea:disabled, select:disabled { color: light-dark(#545454, #aaa); border-color: rgba(118, 118, 118, .3); background-color: light-dark(rgba(239, 239, 239, .3), rgba(59, 59, 59, .3)) }
button:disabled { color: light-dark(rgba(16, 16, 16, .3), rgba(255, 255, 255, .3)); border-color: rgba(118, 118, 118, .3); background-color: light-dark(rgba(239, 239, 239, .3), rgba(19, 1, 1, .3)) }
img { display: inline }
svg:not(:root), symbol, image, marker, pattern, foreignObject { overflow: hidden }
svg { display: inline }
details > summary:first-of-type { display: list-item; list-style: disclosure-closed inside; cursor: default }
details[open] > summary:first-of-type { list-style-type: disclosure-open }
::placeholder { color: ${navigator.vendor.startsWith('Apple') ? 'darkgray' : '#757575'} }
dialog:not([open]) { display: none }
dialog { position: absolute; left: 0; right: 0; margin: auto; border: solid; padding: 1em; background: canvas; color: canvastext; width: fit-content; height: fit-content }
dialog:modal { position: fixed !important; z-index: 2147483647 !important; inset-block: 0; overflow: auto; max-width: calc(100% - 6px - 2em); max-height: calc(100% - 6px - 2em) }
dialog::backdrop { position: fixed; inset: 0; z-index: 2147483647 !important; background: rgba(0, 0, 0, .1) }
[popover] { position: fixed; inset: 0; width: fit-content; height: fit-content; margin: auto; border: solid; padding: .25em; overflow: auto; color: canvastext; background-color: canvas }
[popover]:not(:popover-open):not(dialog[open]) { display: none }
[popover]:popover-open { position: fixed; z-index: 2147483647 !important }
[popover]::backdrop { position: fixed; inset: 0; z-index: 2147483647 !important; pointer-events: none !important }
fieldset { margin: 0 2px; border: 2px groove threedface; padding: .35em .75em .625em; min-width: min-content }
legend { padding: 0 2px }
optgroup { font-weight: bolder }
q::before { content: open-quote } q::after { content: close-quote }
abbr[title], acronym[title] { text-decoration: underline dotted }
nobr { white-space: nowrap }
bdi, output { unicode-bidi: isolate }
progress, meter { appearance: auto }
progress { display: inline-block; vertical-align: -.2em; width: 10em; height: 1em; box-sizing: border-box }
meter { display: inline-block; vertical-align: -.2em; width: 5em; height: 1em; box-sizing: border-box }
iframe { border: 2px inset }
video, canvas { display: inline }
`;

/** The sizes, spacing and fonts this browser gives form controls (they differ from browser to browser and from system to system). */
export function controlDefaults(): string {
  const kinds: [string, string, string?][] = [
    ['input', 'input'], ['textarea', 'textarea'], ['select', 'select'], ['button', 'button'],
    ...['checkbox', 'radio', 'range', 'file', 'color', 'date'].map(t => [`input[type="${t}"]`, 'input', t] as [string, string, string]),
    ['input:is([type="button"], [type="submit"], [type="reset"])', 'input', 'button'],
    ['input:is([type="time"], [type="datetime-local"], [type="month"], [type="week"])', 'input', 'time'],
  ];
  const els = kinds.map(([, tag, type]) => {
    const e = document.createElement(tag);
    if (type) e.setAttribute('type', type);
    e.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0';
    return e;
  });
  viewRoot().append(...els);
  const sides = ['top', 'right', 'bottom', 'left'];
  const css = els.map((e, i) => {
    const s = getComputedStyle(e), v = (p: string) => `${p}:${s.getPropertyValue(p).replace('-webkit-standard', 'system-ui')}`;
    // (WebKit's buttons have a text colour of their own)
    e.style.colorScheme = 'only light'; const light = s.color;
    e.style.colorScheme = 'only dark'; const dark = s.color;
    return `${kinds[i][0]}{color:light-dark(${light},${dark});${[...['font-family', 'font-size', 'font-weight', 'box-sizing'].map(v), ...sides.flatMap(d => [v(`margin-${d}`), v(`padding-${d}`), v(`border-${d}-width`)])].join(';')}}`;
  }).join('\n');
  for (const e of els) e.remove();
  return css;
}
