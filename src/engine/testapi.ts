// window.__recanvas: hooks for tests and measurements (see the `testHooks` option).

import { CElement, CNode, CText, cdoc, ELEMENT_NODE, TEXT_NODE } from './dom';
import type { Engine } from './engine';
import type { Input } from './events';
import type { Box } from './layout/box';
import { parseLen, substituteVars } from './css/values';
import { expand, applyLonghand, ComputedStyle } from './css/computed';

export function installTestApi(eng: Engine, input: Input, reconciler: { flushSyncWork(): void }) {
  /** The frame count, once what was painted is drawn (two animation frames after the raster worker drew it). */
  const drawn = (): number | Promise<number> => {
    const rc = eng.comp.rc;
    if (!rc) return eng.frameCount;
    return rc.idle().then(async () => { while (rc.unshown) await new Promise(r => requestAnimationFrame(r)); }).then(() => new Promise<number>(r => requestAnimationFrame(() => requestAnimationFrame(() => r(eng.frameCount)))));
  };
  const api = {
    engine: eng, input, doc: cdoc,
    /** Resolves once what has been painted is on screen. */
    drawn,
    debug: { parseLen, substituteVars, expand, applyLonghand, ComputedStyle },
    /** Run pending React work, style, layout and paint synchronously. */
    // (with the raster worker, the promise resolves once the frame is on screen)
    flush() { try { reconciler.flushSyncWork(); } catch { /* ignore */ } eng.complete(); eng.paint(); return drawn(); },
    /** Jump CSS animations and transitions to their end state (Playwright's animations: 'disabled'). */
    finishAnimations() { try { reconciler.flushSyncWork(); } catch { /* ignore */ } eng.ensureLayout(); eng.anim.finishAll(); eng.complete(); eng.paint(); return drawn(); },
    query(sel: string) { return cdoc.querySelectorAll(sel); },
    rect(sel: string) { const el = cdoc.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; },
    hit(x: number, y: number) { const h = eng.hitTest(x, y); return h ? describe(h.el) : null; },
    text() { eng.complete(); return cdoc.body.innerText; },
    /** Flat list of element boxes with client rects, for layout diffing against the DOM. */
    layoutDump(): { path: string; x: number; y: number; w: number; h: number; text?: string }[] {
      eng.complete();
      const out: { path: string; x: number; y: number; w: number; h: number; text?: string }[] = [];
      const walk = (n: CNode, path: string) => {
        let i = 0;
        for (const c of n.childNodes) {
          if (c.nodeType !== ELEMENT_NODE) continue;
          const e = c as CElement;
          if (e.localName === 'style' || e.localName === 'script') continue;
          const p = `${path}/${e.localName}[${i++}]`;
          const r = e.getBoundingClientRect();
          out.push({ path: p, x: r.x, y: r.y, w: r.width, h: r.height, cls: e.getAttribute('class') ?? '' } as never);
          if (!e.isSvg) walk(e, p);
        }
      };
      walk(cdoc.body, 'body');
      return out;
    },
    boxOf(sel: string): Box | null { return cdoc.querySelector(sel)?.box ?? null; },
    idle(): Promise<void> { return new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); },
    get busy() { return eng.needLayout || eng.needStyle || eng.frameQueued || eng.deferred.size > 0 || eng.comp.rasterPending || eng.comp.parked; },
  };
  (window as unknown as { __recanvas: typeof api }).__recanvas = api;
  void CText; void TEXT_NODE;
}

function describe(el: CElement) {
  return { tag: el.localName, id: el.id, cls: el.getAttribute('class') ?? '', text: el.textContent.slice(0, 80) };
}
