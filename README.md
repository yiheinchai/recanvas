# recanvas

Render a React web app to `<canvas>` instead of the DOM, from the same source.

recanvas is a drop-in for `react-dom/client`. Your components, your CSS, your router and your headless UI library stay as
they are. recanvas runs React against a tree of its own, works out the CSS cascade, lays the page out, paints it into
canvases in a worker, and turns input on the canvas back into React events. The same build can render to the DOM instead,
chosen when the page loads.

```diff
- import { createRoot } from 'react-dom/client';
+ import { createRoot } from 'recanvas/client';

  createRoot(document.getElementById('root')!).render(<App />);
```

**Read this before you use it.** This is an experimental renderer (version 0.1). It is a re-implementation of a good part of
a browser in script, and it does not make a page faster by itself: in [our measurements](#performance) the DOM won most
scenarios. Drawing to canvas also takes things away from the people who use your app: [see the limits](#what-canvas-costs-your-users).
Use it to explore, for controlled environments, or where drawing the whole interface yourself is the point.

- [Quick start](#quick-start) · [Choosing the renderer](#choosing-dom-or-canvas) · [API](#api) · [How it works](#how-it-works)
- [What is supported](#what-is-supported) · [What canvas costs your users](#what-canvas-costs-your-users) · [Performance](#performance)
- [Testing your app](#testing-your-app) · [Working on recanvas](#working-on-recanvas)

## Quick start

> The name `recanvas` on npm belongs to **an unrelated package**. Install this one from GitHub:

```sh
npm install github:yiheinchai/recanvas
```

Pin a commit (`github:yiheinchai/recanvas#<sha>`) for anything you keep. The built files are in the repository, so there is no
build step. You need React and react-dom 19.0 to 19.3.

**With Vite**, add the plugin and leave your source alone. It points your app's `react-dom/client` import at recanvas:

```ts
// vite.config.ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import recanvas from 'recanvas/vite';

export default defineConfig({
  plugins: [react(), recanvas({ urlParam: 'renderer' })],
});
```

Open the app with `?renderer=dom` and `?renderer=canvas` to compare.

**With another bundler**, change the import as shown at the top. webpack and esbuild are tested. An alias for
`react-dom/client` works too, as long as it leaves out the import inside recanvas itself, which needs the real one
([test/bundlers.mjs](test/bundlers.mjs) shows both).

Import everything else from `react-dom` as before: `createPortal`, `flushSync`, `useFormStatus`, `preload` and the rest work with
recanvas's roots.

## Choosing DOM or canvas

```ts
import { configure, createRoot, supportsCanvas } from 'recanvas/client';

configure({ renderer: () => (localStorage.getItem('look') === 'canvas' && supportsCanvas() ? 'canvas' : 'dom') });
createRoot(root).render(<App />);
```

The choice is made once, when the first root is created. The two renderers are separate chunks loaded on demand, so a page
only downloads the one it uses. In a Vite build the plugin has the page preload the right one.

**Canvas as an option in an existing app.** With `recanvas({ renderer: 'dom', urlParam: 'renderer', storageKey: 'renderer',
bundleReactDom: true })` react-dom stays in the app's own bundle and is used at once, so pages in DOM mode start as they did
before; the engine is only fetched by pages that ask for canvas.

recanvas **falls back to the DOM by itself**, with a console warning or your `onFallback`, when:

- the browser lacks `OffscreenCanvas` with a 2D context, `letterSpacing`, `roundRect`, font metrics or shadow DOM;
- React is not version 19;
- the page is written right to left (`dir="rtl"` on `<html>` or `<body>`);
- the root is the whole document, is not in the page, or has visible content next to it that a canvas would cover;
- the engine does not load.

Where only the worker cannot be used (no `Worker`, a Content Security Policy, a font it cannot get), the page draws on the
main thread.

## API

`recanvas/client` (also `recanvas`)

| | |
| --- | --- |
| `createRoot(container, options?)` | As in react-dom, with `onUncaughtError`, `onCaughtError`, `onRecoverableError` and `identifierPrefix`. Returns `{ render, unmount }`. |
| `hydrateRoot(container, children, options?)` | Hydrates in DOM mode. In canvas mode the server's HTML stays on screen until the first canvas frame, and is not reused. |
| `configure(options)` | Call before the first root. |
| `currentRenderer()` | `'canvas'`, `'dom'`, or `null` before the first root. |
| `supportsCanvas()` | Whether this browser can run the canvas renderer. |
| `preload()` | Starts loading the renderer this page will use. |

| Option | Default | |
| --- | --- | --- |
| `renderer` | `'auto'` | `'auto'` and `'canvas'` draw to canvas where possible, `'dom'` never does. Or a function that returns one. |
| `urlParam` | – | A URL parameter that picks the renderer. |
| `storageKey` | – | A `localStorage` key that remembers it. |
| `worker` | `true` | `false` draws on the main thread. A URL starts the worker from a file: copy or import `recanvas/worker` for pages that do not allow `blob:` workers. |
| `fontTimeout` | `300` | How long the first paint waits for web fonts, in ms. |
| `accessibility` | `true` | Keep [a copy for assistive technology](#accessibility). |
| `testHooks` | `false` | Exposes `window.__recanvas` for the [Playwright helpers](#testing-your-app) and the performance harness. |
| `reactDom` | – | The app's own `react-dom/client`: DOM mode uses it at once instead of loading it on demand. (`bundleReactDom: true` in the Vite plugin.) |
| `onFallback` | warns | Called with the reason when the DOM is used although canvas was asked for. |

`recanvas/vite` takes the same options except `onFallback` and `reactDom`, with plain values only, and `preload: false` to leave out the preload. When its options
or the page's URL or storage say `'dom'`, that is settled before any of the page's modules run.

**Fonts from another origin** need CORS, because the worker draws with them: `<link rel="stylesheet" crossorigin …>` for the
style sheet. Without it the page draws on the main thread, or in the fallback font if the files cannot be read at all.

## How it works

1. **React** renders through `react-reconciler` into a light tree of nodes with the DOM's API. `document.querySelector`, refs,
   `getBoundingClientRect`, `ResizeObserver`, `classList` and so on work on it, which is what libraries need.
2. **Styles** come from the page's real style sheets, read through the CSSOM, with recanvas's own cascade.
3. **Layout** covers block, inline, flex, grid, table, positioning and replaced elements, in the browser's 1/64 px units.
   Where browsers differ or the result depends on the device (control sizes, safe areas, viewport units, line metrics) it
   measures a hidden real element once instead of guessing.
4. **Painting** records drawing operations. A worker replays them into canvas tiles, and parts that move get canvases of
   their own, so scrolling and transforms are composited by the browser.
5. **Input** arrives on the canvas, is hit-tested, and is dispatched through the tree as DOM events. Text fields use a real
   hidden field under the caret, so that on-screen keyboards and input methods have something to talk to.
6. **The page itself** scrolls natively. The canvases follow.

## What is supported

The left column is what the [feature page](test/features/cases.tsx), the examples and the [API tests](test/browser/api.spec.ts) check against the DOM, in
Chromium and WebKit. Firefox is not tested, and the tests run in headless browsers: safe areas, short viewports and late or
unreadable fonts are imitated, not tried on a phone or tablet.

| Area | Same as the browser | Different or missing |
| --- | --- | --- |
| Layout | Block, inline, flex, grid (areas, `minmax`, `auto-fit`, dense), tables, floats, `position` including `fixed` and `sticky`, margin collapsing, `aspect-ratio`, `min()`/`max()`/`clamp()`, container queries, `env(safe-area-inset-*)`, `dvh`/`svh`/`lvh` | `subgrid`, multi-column, right-to-left, vertical writing, masonry, scroll snap |
| Text | Web fonts, weights, spacing, alignment, justification, ellipsis, line clamp, `text-wrap: balance`, emoji and CJK, decoration, shadow, lists and counters, `::before`/`::after` | `::first-letter`, `::first-line`, `font-variation-settings`, the shapes of tabular figures (their width is right), underlines may sit a pixel away, and text edges are grey where Windows and some Linux systems colour them for LCD screens. Lines with `line-height: normal` do not grow for emoji and other characters from fallback fonts |
| Paint | Borders, radius, shadows, gradients, background images, opacity, blend modes, `filter`, `backdrop-filter`, `clip-path`, `mask`, 2D transforms, modern colour spaces | 3D transforms are flat, `background-attachment: fixed`, dashed and dotted borders are spaced a little differently |
| SVG | Shapes, paths, gradients, patterns, markers, text, `use`, clipping | `<filter>`, sprites in another file |
| Motion | CSS transitions and `@keyframes` | `element.animate()` ends at once, `@starting-style` |
| Selectors | `:has()`, `:is()`, `:not()`, `:nth-child(of)`, nesting, `@layer`, `@scope`, `@supports`, `@media`, `@property` | |
| Controls | Text fields, text areas, checkboxes, radios, selects, sliders, date and file fields, `<details>`, `<dialog>`, `popover`, form validation, `FormData` | Unstyled controls have one look, not the platform's. Lists and pickers open natively |
| Embedded | `<img>`, `<picture>`, `srcset`, `<canvas>` (2D and WebGL, in JSX or made by a library), `<iframe>` and `<video>`, for which the page shows real elements in place | Page content drawn over a frame or film (a play button on a video) is hidden by it, unless it is `fixed`, `sticky` or a dialog. `<audio>`, `<embed>` and `<object>` work the same way but are not tested. Broken images have no alternative text |
| React | Everything from `react-dom` that browsers use: portals, `flushSync`, form actions, Suspense, transitions, several roots, resource hints | Hydration (see above), server rendering is react-dom's |
| DOM API | Queries, traversal, mutation, events, geometry, `Resize`/`Intersection`/`MutationObserver`, and everything outside the document tree is the browser's own | Not every property of every element. `node.parentNode` of a top-level node is not `document.body`. `new Range()`, `contenteditable`, `<br>` rectangles. Clicks ignore `clip-path` |

Libraries tested in the examples: React Router, Radix UI, Headless UI, TanStack Virtual, Tailwind CSS 4.

### The examples

Each [example](examples) is a small app built once and run in both modes. "Differs" is the largest share of pixels that are not
the same (desktop and phone sizes, top and end of the page).

| Example | Written with | Chromium differs | WebKit differs |
| --- | --- | --: | --: |
| [plain-css](examples/plain-css) | Plain CSS, images, SVG, animations | 0.10 % | 0.11 % |
| [css-modules](examples/css-modules) | CSS modules, an SVG chart | 0.09 % | 0.09 % |
| [tailwind](examples/tailwind) | Tailwind CSS 4 | 0.01 % | 0.04 % |
| [router](examples/router) | React Router, pictures | 0.01 % | 0.01 % |
| [forms](examples/forms) | Controlled and uncontrolled fields, form actions | 0.01 % | 0.34 % |
| [modals](examples/modals) | Portals, `<dialog>`, popovers | 0 | 0 |
| [long-list](examples/long-list) | 2,000 rows, TanStack Virtual | 0.01 % | 0.02 % |
| [headless](examples/headless) | Radix UI, Headless UI | 0 | 0.03 % |

Each one also has interaction tests ([test/browser](test/browser)) that run the same steps in both renderers and both browsers. The limits in
[pixels.spec.ts](test/browser/pixels.spec.ts) fail the checks if a difference grows.

## What canvas costs your users

A canvas is a picture. What the browser does with text and elements for free is gone, or has to be put back by hand.

### Accessibility

By default recanvas keeps a hidden copy of the page's semantics in the DOM: roles, names, states, text, landmarks, focus and
live changes. The browser's accessibility tree for it is tested against that of the DOM version for the examples, and pressing,
focusing and typing through it work. That is **not** the same as testing with people or with real screen readers, which has not
been done. Known gaps:

- positions are not copied, so exploring by touch and magnifiers that follow objects do not work;
- text made in CSS (`content`) and pictures without a name are not in it, and frames and films come out of order;
- forced colours and other user style sheets do not reach the canvas. Browser zoom and `prefers-*` queries do;
- it costs memory and work: the page has a second, simpler DOM.

If your app has to meet an accessibility standard, use the DOM.

### Everything else

- **Find in page** can match text in the copy, but cannot show where it is.
- **Selecting text** with the mouse or by touch, and copying it, works in text fields only.
- **Translation, reader mode, ad blockers and other extensions** see no page, or only the copy. Password managers are not tested.
- **Search engines and link previews** see what your server sends, which for a client-rendered app is an empty page either way.
- **Printing** gives what is on screen.
- **Developer tools** show canvases, not your elements. Develop in DOM mode.
- **Link status, native context menus, drag and drop between apps**: links open in new tabs with modifier keys, but the context
  menu is the canvas's.

## Performance

Medians of 7 runs, taken with [`npm run perf`](perf/run.mjs) on 22 December 2026: a cloud machine with 4 virtual processors and no
graphics card, headless Chromium 158 and WebKit 26.6, React 19.3.1, production builds. A real phone or laptop will give other
numbers, and nothing here has been measured on one.

| Time until the result is on screen, ms | Chromium, DOM | Chromium, canvas | Main thread, DOM / canvas | WebKit, DOM | WebKit, canvas |
| --- | --: | --: | --: | --: | --: |
| Load: a landing page | 74 | 263 | 41 / 137 | 230 | 413 |
| Load: a list of 2,000 rows | 245 | 333 | 221 / 259 | 486 | 432 |
| Create a table of 7,000 cells | 101 | 326 | 99 / 335 | 174 | 310 |
| Update 6,000 cells | 90 | 291 | 90 / 283 | 151 | 247 |
| Switch theme with 7,000 cells | 37 | 109 | 38 / 92 | 64 | 116 |
| Open a dialog over 7,000 cells | 9 | 69 | 9 / 48 | 54 | 83 |
| Remove 7,000 cells | 16 | 74 | 18 / 38 | 34 | 52 |
| Filter a list of 2,000 rows | 47 | 128 | 48 / 117 | 56 | 231 |
| Mark 2,000 rows | 98 | 257 | 115 / 298 | 228 | 366 |

| Frames per second | Chromium, DOM | Chromium, canvas | Main thread ms, DOM / canvas | WebKit, DOM | WebKit, canvas |
| --- | --: | --: | --: | --: | --: |
| Scroll a list of 2,000 rows | 60 | 59 | 181 / 602 per s | 61 | 38 |
| Scroll a windowed log | 60 | 60 | 10 / 16 per s | 61 | 61 |
| React moves 300 boxes (left, top) | 60 | 59 | 228 / 759 per s | 62 | 52 |
| React moves 300 boxes (transform) | 60 | 59 | 126 / 620 per s | 62 | 59 |
| CSS animates 300 boxes | 60 | 60 | 162 / 710 per s | 32 | 59 |

**The DOM is faster at almost everything here**: loading, creating and updating content, opening a dialog, filtering a list. Canvas
kept up at 60 frames per second in most of the moving scenarios, at the price of a much busier main thread, and fell behind
when scrolling a long page in WebKit. The only two results better than the DOM's are WebKit's, for loading the long list and
for running 300 CSS animations, and headless WebKit without a graphics card is no reason to expect the same on an iPhone.

Canvas also costs a download: 237 KB gzipped for the engine, in place of 62 KB for react-dom's client (a page loads the one it uses).

## Testing your app

With `testHooks: true`, Playwright tests written for the DOM can run against the canvas. Locators are resolved in the drawn tree
and actions are real mouse and keyboard input:

```ts
import { test as base } from '@playwright/test';
import { canvasPage } from 'recanvas/playwright';

export const test = base.extend({
  page: async ({ page, browserName }, use) => use(await canvasPage(page, browserName)),
});
```

The helpers rely on internals of Playwright, and are tested with the version in [package.json](package.json).

## Working on recanvas

```sh
npm ci
npx playwright install chromium webkit
npm run build            # dist/, which is committed
npm run examples         # the examples, with ?renderer=dom or ?renderer=canvas
npm test                 # types, unit tests, and the browser tests in both renderers
npm run test:react       # the API tests with React 19.0, 19.1, 19.2 and 19.3
npm run test:bundlers    # webpack and esbuild
npm run perf             # DOM against canvas
```

`perf` also takes your own pages: see the top of [perf/run.mjs](perf/run.mjs).

## Licence

[MIT](LICENSE). The build contains `react-reconciler` and `scheduler`: see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
