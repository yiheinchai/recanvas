// Playwright for pages drawn by recanvas: the same tests run against the DOM and the canvas.
//
// Locators are Playwright's own (page.getByRole(...), .filter(...), .nth(...) build the usual selector
// strings), but they are resolved in the page by Playwright's injected script against the drawn element
// tree, and actions are performed with real input at the element's coordinates: page.mouse,
// page.touchscreen and page.keyboard, which go through hit testing and the text input just like a user's
// input. Assertions use Playwright's real expect matchers through Locator._expect. The page has to be
// configured with `testHooks: true`.
//
// This relies on internals of playwright-core; it is tested with the version in package.json.
import browserSource from './playwright/browser.js';
import type { Page, Locator, BrowserContext } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, basename, extname } from 'node:path';

const require = createRequire(import.meta.url);
const ACTION_TIMEOUT = 10_000;

let cachedSource: string | null = null;
/** Playwright's injected script source, read from the installed playwright-core bundle. */
function injectedScriptSource(): string {
  if (cachedSource) return cachedSource;
  const bundle = readFileSync(join(dirname(require.resolve('playwright-core/package.json')), 'lib', 'coreBundle.js'), 'utf8');
  const marker = bundle.indexOf('generated/injectedScriptSource.ts');
  if (marker < 0) throw new Error('recanvas: no injected script source found in playwright-core');
  const start = bundle.indexOf(" = '", marker) + 3;
  const end = bundle.indexOf("';\n", start) + 1;
  cachedSource = (0, eval)(bundle.slice(start, end)) as string;
  return cachedSource;
}

function initScript(browserName: string): string {
  const opts = { isUnderTest: false, sdkLanguage: 'javascript', frameSeq: 0, testIdAttributeName: 'data-testid', stableRafCount: 1, browserName, shouldPrependErrorPrefix: false, isUtilityWorld: false, customEngines: [] };
  const factory = `function () { const module = {}; ${injectedScriptSource()}\n return new (module.exports.InjectedScript())(globalThis, ${JSON.stringify(opts)}); }`;
  return browserSource.replace('__PW_INJECTED_FACTORY__', () => factory);
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
type Res<T = unknown> = { value?: T; error?: string; wait?: string; point?: { x: number; y: number } };

class TimeoutError extends Error { name = 'TimeoutError'; }

async function call<T>(page: Page, method: string, ...args: unknown[]): Promise<Res<T>> {
  return page.evaluate(([m, a]) => {
    const api = (window as unknown as { __recanvasDriver?: Record<string, (...x: unknown[]) => unknown> }).__recanvasDriver;
    if (!api || !(window as unknown as { __recanvas?: unknown }).__recanvas) return { wait: 'waiting for the canvas renderer' };
    return api[m as string](...(a as unknown[]));
  }, [method, args] as const) as Promise<Res<T>>;
}

/** Like call(), but first waits for an animation frame: Playwright's stability check compares the element's
 * box across animation frames, and the wait lets the renderer paint and React run its scheduled effects. */
async function callAfterFrame<T>(page: Page, method: string, ...args: unknown[]): Promise<Res<T>> {
  return page.evaluate(async ([m, a]) => {
    const api = (window as unknown as { __recanvasDriver?: Record<string, (...x: unknown[]) => unknown> }).__recanvasDriver;
    if (!api || !(window as unknown as { __recanvas?: unknown }).__recanvas) return { wait: 'waiting for the canvas renderer' };
    await api.frame();
    return api[m as string](...(a as unknown[]));
  }, [method, args] as const) as Promise<Res<T>>;
}

/** Retry an in-page step until it yields a value (or a point), an error, or the timeout. */
async function retry<T>(_page: Page, what: string, timeout: number | undefined, step: () => Promise<Res<T>>): Promise<Res<T>> {
  const t = timeout ?? ACTION_TIMEOUT;
  const deadline = Date.now() + (t || 1e9);
  const waits = [0, 20, 50, 100, 100, 500];
  let last = 'waiting';
  for (let i = 0; ; i++) {
    let r: Res<T>;
    try { r = await step(); } catch (e) {
      const msg = String((e as Error).message);
      // navigation tore down the context: try again
      if (/Execution context was destroyed|Cannot find context|Target page, context or browser has been closed/.test(msg) && !/has been closed/.test(msg)) { await sleep(50); continue; }
      throw e;
    }
    if (r.error) throw new Error(`${what}: ${r.error}`);
    if (!r.wait) return r;
    last = r.wait;
    if (Date.now() > deadline) throw new TimeoutError(`${what}: Timeout ${t}ms exceeded.\nCall log:\n  - ${last}`);
    await sleep(waits[Math.min(i, waits.length - 1)]);
  }
}

const LOCATOR_FACTORIES = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByAltText', 'getByTestId',
  'filter', 'first', 'last', 'nth', 'and', 'or', 'describe']);

function isLocator(v: unknown): v is Locator { return !!v && typeof v === 'object' && (v as { _apiName?: string })._apiName === 'Locator'; }

type ClickOpts = { button?: 'left' | 'right' | 'middle'; clickCount?: number; delay?: number; position?: { x: number; y: number }; modifiers?: string[]; force?: boolean; timeout?: number; trial?: boolean; noWaitAfter?: boolean; steps?: number };

export function wrapLocator(page: Page, real: Locator): Locator {
  const sel = () => (real as unknown as { _selector: string })._selector;
  const desc = (m: string) => `locator.${m}`;

  async function point(method: string, o: ClickOpts & { enabled?: boolean; hitTest?: boolean }) {
    // like Playwright, each time another element intercepts the point the next attempt scrolls differently
    let intercepted = 0;
    const r = await retry(page, desc(method), o.timeout, async () => {
      const res = await callAfterFrame<{ x: number; y: number }>(page, 'actionPoint', sel(), { force: !!o.force, position: o.position, enabled: o.enabled !== false, stable: !o.force, hitTest: o.hitTest, scroll: intercepted });
      if (res.wait && /intercepts pointer events/.test(res.wait)) intercepted++;
      return res;
    });
    return r.point!;
  }
  async function withModifiers<T>(mods: string[] | undefined, fn: () => Promise<T>) {
    const keys = (mods ?? []).map(m => (m === 'ControlOrMeta' ? (process.platform === 'darwin' ? 'Meta' : 'Control') : m));
    for (const k of keys) await page.keyboard.down(k);
    try { return await fn(); } finally { for (const k of keys.reverse()) await page.keyboard.up(k); }
  }
  /** One in-page call without waiting (count, isVisible...): a not-yet-booted renderer reads as empty. */
  async function now<T>(method: string, api: string, ...args: unknown[]): Promise<T | undefined> {
    const r = await call<T>(page, api, ...args);
    if (r.error) throw new Error(`${desc(method)}: ${r.error}`);
    return r.value;
  }
  async function stateOf(state: string, timeout?: number) {
    const r = await retry(page, desc('is' + state), timeout, () => call<{ matches: boolean }>(page, 'state', sel(), state));
    return r.value!.matches;
  }

  const overrides: Record<string, (...a: never[]) => unknown> = {
    async click(o: ClickOpts = {}) {
      const p = await point('click', o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.click(p.x, p.y, { button: o.button, clickCount: o.clickCount, delay: o.delay }));
    },
    async dblclick(o: ClickOpts = {}) {
      const p = await point('dblclick', o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.dblclick(p.x, p.y, { button: o.button, delay: o.delay }));
    },
    async tap(o: ClickOpts = {}) {
      const p = await point('tap', o);
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.touchscreen.tap(p.x, p.y));
    },
    async hover(o: ClickOpts = {}) {
      const p = await point('hover', { ...o, enabled: false });
      if (o.trial) return;
      await withModifiers(o.modifiers, () => page.mouse.move(p.x, p.y, { steps: o.steps }));
    },
    async focus(o: { timeout?: number } = {}) { await retry(page, desc('focus'), o.timeout, () => call(page, 'focus', sel())); },
    async blur(o: { timeout?: number } = {}) { await retry(page, desc('blur'), o.timeout, () => call(page, 'blur', sel())); },
    async fill(value: string, o: { force?: boolean; timeout?: number } = {}) {
      const r = await retry(page, desc('fill'), o.timeout, () => callAfterFrame<{ empty: boolean } | string>(page, 'prepareFill', sel(), !!o.force));
      if (r.value === 'contenteditable') { await page.keyboard.press('ControlOrMeta+A'); }
      if (value === '') { if (!(r.value as { empty?: boolean }).empty) await page.keyboard.press('Delete'); }
      else await page.keyboard.insertText(value);
    },
    async clear(o: { force?: boolean; timeout?: number } = {}) { return (overrides.fill as (v: string, o: object) => Promise<void>)('', o); },
    async press(key: string, o: { delay?: number; timeout?: number } = {}) {
      await retry(page, desc('press'), o.timeout, () => call(page, 'focus', sel()));
      await page.keyboard.press(key, { delay: o.delay });
    },
    async pressSequentially(text: string, o: { delay?: number; timeout?: number } = {}) {
      await retry(page, desc('pressSequentially'), o.timeout, () => call(page, 'focus', sel()));
      await page.keyboard.type(text, { delay: o.delay });
    },
    async type(text: string, o: { delay?: number; timeout?: number } = {}) { return (overrides.pressSequentially as (t: string, o: object) => Promise<void>)(text, o); },
    async setChecked(checked: boolean, o: ClickOpts = {}) {
      const isChecked = await stateOf('checked', o.timeout).catch(async () => { throw new Error(`${desc('setChecked')}: Not a checkbox or radio button`); });
      if (isChecked === checked) return;
      const p = await point(checked ? 'check' : 'uncheck', o);
      if (o.trial) return;
      await page.mouse.click(p.x, p.y);
      const now = await stateOf('checked', o.timeout);
      if (now !== checked) throw new Error(`${desc(checked ? 'check' : 'uncheck')}: Clicking the checkbox did not change its state`);
    },
    async check(o: ClickOpts = {}) { return (overrides.setChecked as (c: boolean, o: object) => Promise<void>)(true, o); },
    async uncheck(o: ClickOpts = {}) { return (overrides.setChecked as (c: boolean, o: object) => Promise<void>)(false, o); },
    async selectOption(values: unknown, o: { timeout?: number; force?: boolean } = {}) {
      const list = values == null ? [] : Array.isArray(values) ? values : [values];
      const opts = list.map(v => (typeof v === 'string' ? { valueOrLabel: v } : v));
      const r = await retry(page, desc('selectOption'), o.timeout, async () => {
        const x = await call<string[] | string>(page, 'selectOptions', sel(), opts);
        if (typeof x.value === 'string' && x.value.startsWith('error:')) return { wait: x.value.slice(6) };
        return x;
      });
      return r.value;
    },
    async setInputFiles(files: unknown, o: { timeout?: number } = {}) {
      const list = (Array.isArray(files) ? files : [files]) as (string | { name: string; mimeType: string; buffer: Buffer })[];
      const payloads = list.map(f => {
        if (typeof f === 'string') return { name: basename(f), mimeType: mimeOf(f), buffer: readFileSync(f).toString('base64'), lastModifiedMs: Date.now() };
        return { name: f.name, mimeType: f.mimeType, buffer: Buffer.from(f.buffer).toString('base64'), lastModifiedMs: Date.now() };
      });
      await retry(page, desc('setInputFiles'), o.timeout, () => call(page, 'setInputFiles', sel(), payloads));
    },
    async dispatchEvent(type: string, init?: object, o: { timeout?: number } = {}) {
      await retry(page, desc('dispatchEvent'), o.timeout, () => call(page, 'dispatchEvent', sel(), type, init ?? {}));
    },
    async scrollIntoViewIfNeeded(o: { timeout?: number } = {}) { await retry(page, desc('scrollIntoViewIfNeeded'), o.timeout, () => call(page, 'scrollIntoView', sel())); },
    async boundingBox(o: { timeout?: number } = {}) { return (await retry(page, desc('boundingBox'), o.timeout, () => call(page, 'boundingBox', sel()))).value ?? null; },
    async textContent(o: { timeout?: number } = {}) { return (await retry(page, desc('textContent'), o.timeout, () => call(page, 'prop', sel(), 'textContent'))).value; },
    async innerText(o: { timeout?: number } = {}) { return (await retry(page, desc('innerText'), o.timeout, () => call(page, 'prop', sel(), 'innerText'))).value; },
    async innerHTML(o: { timeout?: number } = {}) { return (await retry(page, desc('innerHTML'), o.timeout, () => call(page, 'prop', sel(), 'innerHTML'))).value; },
    async inputValue(o: { timeout?: number } = {}) { return (await retry(page, desc('inputValue'), o.timeout, () => call(page, 'prop', sel(), 'inputValue'))).value; },
    async getAttribute(name: string, o: { timeout?: number } = {}) { return (await retry(page, desc('getAttribute'), o.timeout, () => call(page, 'prop', sel(), 'attr', name))).value; },
    async allTextContents() { return (await now<string[]>('allTextContents', 'all', sel(), 'textContent')) ?? []; },
    async allInnerTexts() { return (await now<string[]>('allInnerTexts', 'all', sel(), 'innerText')) ?? []; },
    async count() { return (await now<number>('count', 'count', sel())) ?? 0; },
    async isVisible() { return !!(await now<boolean>('isVisible', 'isVisible', sel())); },
    async isHidden() { return !(await now<boolean>('isHidden', 'isVisible', sel())); },
    async isChecked(o: { timeout?: number } = {}) { return stateOf('checked', o.timeout); },
    async isDisabled(o: { timeout?: number } = {}) { return stateOf('disabled', o.timeout); },
    async isEnabled(o: { timeout?: number } = {}) { return stateOf('enabled', o.timeout); },
    async isEditable(o: { timeout?: number } = {}) { return stateOf('editable', o.timeout); },
    async all() {
      const n = (await call<number>(page, 'count', sel())).value ?? 0;
      return Array.from({ length: n }, (_, i) => wrapLocator(page, real.nth(i)));
    },
    async waitFor(o: { state?: 'attached' | 'detached' | 'visible' | 'hidden'; timeout?: number } = {}) {
      const state = o.state ?? 'visible';
      await retry(page, desc('waitFor'), o.timeout ?? 30_000, async () => {
        const n = (await call<number>(page, 'count', sel())).value ?? 0;
        if (state === 'attached') return n ? { value: true } : { wait: 'waiting for attached' };
        if (state === 'detached') return n ? { wait: 'waiting for detached' } : { value: true };
        const v = (await call<boolean>(page, 'isVisible', sel())).value;
        if (state === 'visible') return v ? { value: true } : { wait: 'waiting for visible' };
        return v ? { wait: 'waiting for hidden' } : { value: true };
      });
    },
    async evaluate(fn: unknown, arg?: unknown, o: { timeout?: number } = {}) {
      const src = typeof fn === 'function' ? fn.toString() : `() => (${String(fn)})`;
      return (await retry(page, desc('evaluate'), o.timeout, () => call(page, 'evaluate', sel(), src, arg, false))).value;
    },
    async evaluateAll(fn: unknown, arg?: unknown) {
      const src = typeof fn === 'function' ? fn.toString() : `() => (${String(fn)})`;
      return now('evaluateAll', 'evaluate', sel(), src, arg, true);
    },
    async screenshot(o: Record<string, unknown> = {}) {
      const r = await retry(page, desc('screenshot'), o.timeout as number | undefined, () => call<{ x: number; y: number; width: number; height: number }>(page, 'boundingBox', sel()));
      return page.screenshot({ ...o, clip: r.value! });
    },
    async highlight() { /* no-op */ },
    async ariaSnapshot(o: { timeout?: number; mode?: string } = {}) { return (await retry(page, desc('ariaSnapshot'), o.timeout, () => call<string>(page, 'ariaSnapshot', sel(), o.mode))).value; },
    async _expect(expression: string, options: Record<string, unknown>) {
      return canvasExpect(page, sel(), expression, options);
    },
  };

  return new Proxy(real, {
    get(target, key, receiver) {
      if (typeof key === 'string' && key in overrides) return overrides[key];
      const v = Reflect.get(target, key, receiver);
      if (typeof v === 'function' && typeof key === 'string' && LOCATOR_FACTORIES.has(key)) {
        return (...args: unknown[]) => {
          const r = (v as (...a: unknown[]) => unknown).apply(target, args);
          return isLocator(r) ? wrapLocator(page, r) : r;
        };
      }
      if (typeof v === 'function') return (v as (...a: unknown[]) => unknown).bind(target);
      return v;
    },
  });
}

/** Locator._expect for the canvas: poll Playwright's in-page matcher against the renderer's tree. */
async function canvasExpect(page: Page, selector: string | undefined, expression: string, options: Record<string, unknown>) {
  const { timeout, signal: _signal, title: _title, ...rest } = options as { timeout?: number; signal?: unknown; title?: unknown; isNot?: boolean };
  void _signal; void _title;
  const params = { expression, ...rest, isNot: !!rest.isNot };
  const t = typeof timeout === 'number' ? timeout : 5000;
  const deadline = Date.now() + t;
  const waits = [0, 100, 250, 500, 1000];
  let last: { matches?: boolean; received?: { value: unknown }; log?: string; missing?: boolean; error?: string } = {};
  const log: string[] = [`waiting for ${selector ?? 'page'}`];
  for (let i = 0; ; i++) {
    try {
      last = await page.evaluate(([s, p]) => {
        const api = (window as unknown as { __recanvasDriver?: { expect(s: string | undefined, p: unknown): unknown } }).__recanvasDriver;
        if (!api || !(window as unknown as { __recanvas?: unknown }).__recanvas) return { matches: (p as { isNot: boolean }).isNot, missing: true, log: '  waiting for the canvas renderer' };
        return api.expect(s, p);
      }, [selector, params] as const) as typeof last;
    } catch (e) {
      const msg = String((e as Error).message);
      if (/Execution context was destroyed|Cannot find context/.test(msg)) { await sleep(50); continue; }
      throw e;
    }
    if (last.error) return { matches: params.isNot, errorMessage: 'Error: ' + last.error.replace(/^Error: /, ''), log };
    if (last.log && log[log.length - 1] !== last.log) log.push(last.log);
    if (last.matches !== params.isNot) return { matches: last.matches };
    if (Date.now() >= deadline) {
      return { matches: params.isNot, received: last.received, log, timedOut: true, errorMessage: last.missing ? 'element(s) not found' : undefined };
    }
    await sleep(Math.min(waits[Math.min(i, waits.length - 1)], Math.max(0, deadline - Date.now())));
  }
}

const LOCATOR_PAGE_METHODS = new Set(['locator', 'getByRole', 'getByText', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByAltText', 'getByTestId']);

const wrapped = new WeakMap<Page, Page>();
const proxies = new WeakSet<Page>();
/** A Page whose locators resolve against the canvas renderer. Everything else is the real Page. */
export function wrapPage(page: Page): Page {
  if (proxies.has(page)) return page;
  const have = wrapped.get(page);
  if (have) return have;
  const p = new Proxy(page, {
    get(target, key, receiver) {
      const v = Reflect.get(target, key, receiver);
      if (typeof v === 'function' && typeof key === 'string' && LOCATOR_PAGE_METHODS.has(key)) {
        return (...args: unknown[]) => wrapLocator(target, (v as (...a: unknown[]) => Locator).apply(target, args));
      }
      if (typeof v === 'function') return (v as (...a: unknown[]) => unknown).bind(target);
      return v;
    },
  });
  wrapped.set(page, p);
  proxies.add(p);
  return p;
}

const installed = new WeakSet<Page>(), contexts = new WeakSet<BrowserContext>();
/** Prepare a page for a site drawn by recanvas and return it with locators that work there. Call it before `goto`. */
export async function canvasPage(page: Page, browserName: string): Promise<Page> {
  if (proxies.has(page)) return page;
  if (!installed.has(page)) { installed.add(page); await page.addInitScript(initScript(browserName)); }
  return wrapPage(page);
}
/** Pages opened later in this context (a second tab) are prepared too. */
export function canvasContext(context: BrowserContext, browserName: string): BrowserContext {
  if (contexts.has(context)) return context;
  contexts.add(context);
  const newPage = context.newPage.bind(context);
  context.newPage = async () => canvasPage(await newPage(), browserName);
  return context;
}

function mimeOf(f: string) {
  const e = extname(f).toLowerCase();
  return ({ '.json': 'application/json', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.csv': 'text/csv', '.md': 'text/markdown', '.pdf': 'application/pdf' } as Record<string, string>)[e] ?? 'application/octet-stream';
}
