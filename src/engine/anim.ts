// CSS animations (@keyframes) and transitions for the canvas renderer.
// After each restyle the animator compares an element's previous and new computed style: it starts,
// keeps or cancels animations by animation-name, and starts transitions for changed properties listed in
// transition-property. Every frame it writes interpolated values into the element's computed style
// object (the same object its boxes paint from) and fires animation*/transitionend events.

import type { CElement } from './dom';
import { ComputedStyle, INHERITED, PROP_KEY, expand, applyLonghand } from './css/computed';
import { splitComma, substituteVars } from './css/values';
import { parseColor, mix, rgbaString } from './paint/color';
import type { Keyframes } from './css/sheet';
import { isShared, ownStyle, styleWritten, type StyleEngine } from './css/cascade';

type Key = keyof ComputedStyle;
type Val = unknown;

/** Properties that change only painting (anything else re-runs layout while it animates). */
const INHERITS = new Set<string>(INHERITED as string[]);
const PAINT_ONLY = new Set<string>(['opacity', 'transform', 'translate', 'rotate', 'scale', 'transformOrigin', 'backgroundColor', 'color', 'borderTopColor', 'borderRightColor',
  'borderBottomColor', 'borderLeftColor', 'outlineColor', 'textDecorationColor', 'boxShadow', 'filter', 'backdropFilter', 'fill', 'stroke', 'fillOpacity', 'strokeOpacity',
  'strokeDashoffset', 'stopColor', 'visibility', 'clipPath', 'backgroundPosition', 'backgroundPositionX', 'backgroundPositionY', 'webkitTextFillColor', 'caretColor', 'textShadow']);
/** Properties whose change can create or remove a stacking context (layout re-runs at start and end). */
const SC_KEYS = new Set<string>(['opacity', 'transform', 'translate', 'rotate', 'scale', 'filter', 'backdropFilter', 'clipPath']);
const NOT_ANIMATABLE = new Set<string>(['display', 'animationName', 'animationDuration', 'animationTimingFunction', 'animationDelay', 'animationIterationCount', 'animationDirection',
  'animationFillMode', 'animationPlayState', 'transitionProperty', 'transitionDuration', 'transitionTimingFunction', 'transitionDelay', 'vars', 'specifiedKeys', 'content']);

const builtFrames = new WeakMap<ComputedStyle, Map<Keyframes, { frames: Frame[]; keys: Key[] }>>();
interface Frame { offset: number; values: Map<Key, Val>; easing: string | null }
interface Anim {
  name: string; frames: Frame[]; keys: Key[];
  start: number; duration: number; delay: number; iterations: number; direction: string; fill: string; easing: string; paused: boolean;
  startedFired: boolean; lastIteration: number; done: boolean;
}
interface Trans { key: Key; css: string; from: Val; to: Val; start: number; duration: number; delay: number; easing: string; done: boolean }
interface ElState { anims: Anim[]; names: string; trans: Map<Key, Trans>; cs: ComputedStyle | null; base: Map<Key, Val>; applied: Set<Key>;
  /** The compositor runs it (see Animator.compositable): its styles hold the end state and it needs no frames. */
  promoted?: boolean;
  /** Whether the compositor can run it was already decided (for the animations and transitions it has now). */
  judged?: boolean;
  /** Why this engine runs it itself (for debugging). */
  why?: string }

/** An animation or transition as the Web Animations API takes it. `elapsed`: how far it already is (ms). */
export interface Effect { frames: Keyframe[]; timing: KeyframeEffectOptions; elapsed: number; anim: Anim | null; trans: Trans | null }

export interface AnimHost {
  styles: StyleEngine;
  vw: number; vh: number;
  invalidatePaint(): void;
  invalidateLayout(el: CElement): void;
  /** An element has a new style object with the values its old one had. */
  restyledTo?(el: CElement): void;
  /** An element's computed style was written in place. */
  styleWrittenTo?(el: CElement): void;
  /** An animated value the element's children inherit changed. */
  inheritedWritten?(el: CElement): void;
  /** The animations of an element run by the compositor changed: it is no longer run there. */
  unpromote?(el: CElement): void;
  fire(el: CElement, type: string, init: Record<string, unknown>): void;
  now(): number;
}

export class Animator {
  host: AnimHost;
  states = new Map<CElement, ElState>();
  pendingEvents: (() => void)[] = [];
  constructor(host: AnimHost) { this.host = host; }

  /** True while some animation or transition still changes values (finished fills do not need frames). */
  /** Whether this element's animated values can still change. */
  running(el: CElement): boolean {
    const st = this.states.get(el);
    if (!st || st.promoted) return false;
    if (st.trans.size) return true;
    for (const a of st.anims) if (!a.done && !(a.paused && a.startedFired)) return true;
    return false;
  }
  get active() {
    for (const el of this.states.keys()) if (this.running(el)) return true;
    return false;
  }

  /** The running animations and transitions of an element, when the browser's compositor can run them: they change
   * only opacity and transform (`move`), only the box shadow (`shadow`), or only where its background is (`back`). */
  compositable(el: CElement): { kind: 'move' | 'shadow' | 'back'; effects: Effect[]; still: { opacity: number; transform: string } } | null {
    const st = this.states.get(el), b = el.box;
    if (!st || !st.cs || !b || st.promoted) return null;
    const cs = st.cs, now = this.host.now();
    const live = st.anims.filter(a => !a.done);
    if (!live.length && !st.trans.size) return null;
    if (live.some(a => a.paused) || (live.length && st.anims.length > live.length)) return null;
    const keys = new Set<string>([...live.flatMap(a => a.keys as string[]), ...(st.trans.keys() as Iterable<string>)]);
    const move = [...keys].every(k => k === 'opacity' || k === 'transform'), shadow = keys.size === 1 && keys.has('boxShadow');
    const back = [...keys].every(k => k === 'backgroundPositionX' || k === 'backgroundPositionY');
    if (!keys.size || (!move && shadow === false && !back)) return null;
    if (move && (cs.translate !== 'none' || cs.rotate !== 'none' || cs.scale !== 'none')) return null;
    // lengths relative to the box or its font are resolved: the compositor's element has neither
    const conv = (k: Key, v: Val): string | number | null => {
      if (k === 'opacity') return v as number;
      const t = String(v);
      if (!back && /calc|var\(|-cv-mix|\dem\b|\dch\b|\dex\b/.test(t)) return null;
      if (k === 'boxShadow') return t;
      if (back) return typeof v === 'object' && v && 'px' in v ? `calc(${(v as { px: number; pct: number }).px}px + ${(v as { px: number; pct: number }).pct}%)` : typeof v === 'number' ? `${v}px` : t;
      return t.replace(/(translate3d|translateX|translateY|translate)\(([^)]*)\)/g, (_m, fn: string, args: string) => `${fn}(${args.split(',').map((x, i) => {
        const p = /^\s*(-?[\d.]+(?:e-?\d+)?)%\s*$/.exec(x);
        if (!p) return x.trim();
        return `${parseFloat(p[1]) / 100 * (fn === 'translateY' || i === 1 ? b.h : b.w)}px`;
      }).join(', ')})`);
    };
    const effects: Effect[] = [];
    let bad = false;
    const val = (k: Key, v: Val) => { const c = conv(k, v); if (c == null || (!back && typeof c === 'string' && c.includes('%'))) bad = true; return c ?? ''; };
    for (const a of live) {
      const base = (k: Key) => (st.base.has(k) ? st.base.get(k) : cs[k]);
      const fr = a.frames.map(f => { const o: Record<string, unknown> = { offset: f.offset, easing: f.easing ?? a.easing }; for (const [k, v] of f.values) o[k as string] = val(k, v); return o; });
      if (!fr.length || !(a.duration > 0)) return null;
      // keyframes the animation leaves out come from the element's own style
      for (const at of [0, 1]) {
        let f = fr.find(x => x.offset === at);
        if (!f) { f = { offset: at, easing: a.easing }; if (at) fr.push(f); else fr.unshift(f); }
        for (const k of a.keys) if (!(k in f)) f[k as string] = val(k, base(k));
      }
      effects.push({ frames: fr as Keyframe[], timing: { duration: a.duration, delay: a.delay, iterations: a.iterations, direction: a.direction as PlaybackDirection, fill: a.fill as FillMode }, elapsed: now - a.start, anim: a, trans: null });
    }
    for (const [k, t] of st.trans) {
      if (!(t.duration > 0)) return null;
      effects.push({ frames: [{ [k]: val(k, t.from), easing: t.easing }, { [k]: val(k, t.to) }] as Keyframe[], timing: { duration: t.duration, delay: t.delay, fill: 'both' }, elapsed: now - t.start, anim: null, trans: t });
    }
    const end = this.endValues(el, st);
    const still = { opacity: (end.get('opacity') ?? cs.opacity) as number, transform: String(val('transform', end.get('transform') ?? cs.transform)) };
    if (bad) return null;
    return { kind: move ? 'move' : shadow ? 'shadow' : 'back', effects, still };
  }
  /** What the animated properties are once everything has finished (an endless animation: without it). */
  private endValues(el: CElement, st: ElState): Map<Key, Val> {
    const cs = st.cs!, out = new Map<Key, Val>();
    const base = (k: Key) => (st.base.has(k) ? st.base.get(k) : cs[k]);
    for (const a of st.anims) {
      const fills = (a.fill === 'forwards' || a.fill === 'both') && a.iterations !== Infinity;
      if (!fills) { for (const k of a.keys) if (!out.has(k)) out.set(k, base(k)); continue; }
      for (const [k, v] of this.sampleAnim(el, { ...a, startedFired: true, done: true }, a.start + a.delay + a.duration * a.iterations + 1, base).values) out.set(k, v);
    }
    for (const [k, t] of st.trans) out.set(k, t.to);
    return out;
  }
  /** The compositor runs this element's animations from now on: its style takes their end state. */
  promote(el: CElement, shadow: boolean) {
    const st = this.states.get(el)!;
    st.promoted = true;
    this.hold(el, st, shadow);
  }
  private heldShadow = new WeakSet<ElState>();
  /** The element's style, as an object of its own that can be written to. */
  private own(el: CElement, st: ElState): ComputedStyle {
    const cs = st.cs!, o = ownStyle(cs);
    if (o !== cs) { st.cs = o; if (el.computed === cs) { el.computed = o; this.host.restyledTo?.(el); } }
    return o;
  }
  private hold(el: CElement, st: ElState, shadow: boolean) {
    const cs = this.own(el, st), end = this.endValues(el, st);
    if (shadow) { this.heldShadow.add(st); end.set('boxShadow', 'none'); }
    styleWritten(cs, [...end.keys()] as string[]);
    this.host.styleWrittenTo?.(el);
    for (const [k, v] of end) {
      if (!st.base.has(k)) st.base.set(k, cs[k]);
      st.applied.add(k);
      (cs as unknown as Record<string, Val>)[k as string] = v;
    }
  }
  /** Back to this engine's own frames (the compositor stopped running it before it finished). */
  release(el: CElement) { const st = this.states.get(el); if (st) { st.promoted = false; st.judged = true; } }
  rejudge(el: CElement) { const st = this.states.get(el); if (st) st.judged = false; }
  /** The compositor finished running this element's animations. */
  finishPromoted(el: CElement) {
    const st = this.states.get(el);
    if (!st || !st.promoted) return;
    st.promoted = false; st.judged = false;
    for (const a of st.anims) {
      if (a.done) continue;
      if (!a.startedFired) { a.startedFired = true; this.queue(el, 'animationstart', { animationName: a.name, elapsedTime: 0 }); }
      a.done = true;
      this.queue(el, 'animationend', { animationName: a.name, elapsedTime: a.duration * a.iterations / 1000 });
    }
    for (const t of st.trans.values()) this.queue(el, 'transitionend', { propertyName: t.css, elapsedTime: t.duration / 1000 });
    st.trans.clear();
    // (a held box shadow is written again; everything else already has its final value)
    if (this.heldShadow.has(st) && st.cs) {
      this.heldShadow.delete(st);
      const v = this.endValues(el, st).get('boxShadow') ?? st.base.get('boxShadow');
      styleWritten(st.cs, ['boxShadow']); this.host.styleWrittenTo?.(el);
      st.cs.boxShadow = v as string;
    }
    if (!st.anims.length) this.states.delete(el);
  }
  /** Current values of animations the compositor runs (a transition that interrupts one starts from them). */
  private sampleNow(el: CElement, st: ElState, now: number): Map<Key, Val> {
    const out = new Map<Key, Val>(), base = (k: Key) => (st.base.has(k) ? st.base.get(k) : st.cs![k]);
    for (const a of st.anims) for (const [k, v] of this.sampleAnim(el, { ...a, startedFired: true, done: true, lastIteration: Infinity }, now, base).values) out.set(k, v);
    for (const [k, t] of st.trans) { const e = now - t.start - t.delay; out.set(k, e < 0 ? t.from : interpolate(t.from, t.to, ease(t.easing, Math.min(1, e / t.duration)), k)); }
    return out;
  }

  /** Called after an element's style was recomputed (prev = the old computed style, or null when new). */
  onStyle(el: CElement, prev: ComputedStyle | null, cs: ComputedStyle, parent: ComputedStyle | null) {
    let st = this.states.get(el);
    const now = this.host.now();
    const shown = st?.promoted && st.cs ? this.sampleNow(el, st, now) : null;
    let changed = false;
    // ---- animations ----
    const names = cs.display === 'none' ? 'none' : cs.animationName;
    if (names !== 'none' || st?.anims.length) {
      if (!st || st.names !== names) {
        const old = st?.anims ?? [];
        st ||= this.newState();
        st.names = names;
        const list = names === 'none' ? [] : splitComma(names).map(s => s.trim());
        const get = (v: string, i: number) => { const p = splitComma(v); return (p[i % p.length] ?? p[0] ?? '').trim(); };
        const anims: Anim[] = [];
        list.forEach((name, i) => {
          if (name === 'none') return;
          const keep = old.find(a => a.name === name && !anims.includes(a));
          if (keep) { anims.push(keep); return; }
          const kf = this.host.styles.keyframes.get(name);
          if (!kf) return;
          const it = get(cs.animationIterationCount, i);
          const a: Anim = {
            name, frames: [], keys: [], start: now,
            duration: time(get(cs.animationDuration, i)), delay: time(get(cs.animationDelay, i)),
            iterations: it === 'infinite' ? Infinity : Math.max(0, parseFloat(it) || 0),
            direction: get(cs.animationDirection, i) || 'normal', fill: get(cs.animationFillMode, i) || 'none',
            easing: get(cs.animationTimingFunction, i) || 'ease', paused: get(cs.animationPlayState, i) === 'paused',
            startedFired: false, lastIteration: 0, done: false,
          };
          // (elements that share a style have the same frames)
          const known = isShared(cs) ? builtFrames.get(cs)?.get(kf) : undefined;
          if (known) { a.frames = known.frames; a.keys = known.keys; }
          else {
            this.buildFrames(a, kf, el, cs, parent);
            if (isShared(cs)) { let m = builtFrames.get(cs); if (!m) builtFrames.set(cs, (m = new Map())); m.set(kf, { frames: a.frames, keys: a.keys }); }
          }
          anims.push(a);
        });
        for (const a of old) if (!anims.includes(a) && !a.done) this.queue(el, 'animationcancel', { animationName: a.name, elapsedTime: 0 });
        st.anims = anims;
        changed = true;
        this.states.set(el, st);
      }
    }
    // ---- transitions ----
    if (prev && prev !== cs && cs.display !== 'none' && prev.display !== 'none' && (cs.transitionDuration !== '0s' || st?.trans.size)) {
      const props = splitComma(cs.transitionProperty).map(s => s.trim().toLowerCase());
      const durs = splitComma(cs.transitionDuration), dels = splitComma(cs.transitionDelay), eases = splitComma(cs.transitionTimingFunction);
      const entry = (css: string): number => { let idx = -1; props.forEach((p, i) => { if (p === css || p === 'all') idx = i; }); return idx; };
      for (const k of transitionKeys(cs.transitionProperty, props, st)) {
        const css = cssName(k as string);
        const i = entry(css);
        const running = st?.trans.get(k);
        const from = shown?.has(k) ? shown.get(k) : prev[k], to = cs[k];
        if (i < 0) { if (running) { st!.trans.delete(k); changed = true; } continue; }
        const dur = time((durs[i % durs.length] ?? '0s').trim()), del = time((dels[i % dels.length] ?? '0s').trim());
        if (running && same(running.to, to)) continue;
        if (shown?.has(k) && !running && same(prev[k], to)) continue; // (an animation the compositor runs, not a change)
        if (same(from, to)) { if (running) { st!.trans.delete(k); changed = true; } continue; }
        if (dur + del <= 0 || !interpolable(from, to, k)) { if (running) { st!.trans.delete(k); changed = true; } continue; }
        st ||= this.newState();
        changed = true;
        st.trans.set(k, { key: k, css, from, to, start: now, duration: dur, delay: del, easing: (eases[i % eases.length] ?? 'ease').trim(), done: false });
        this.states.set(el, st);
        this.queue(el, 'transitionrun', { propertyName: css, elapsedTime: 0 });
        if (del <= 0) this.queue(el, 'transitionstart', { propertyName: css, elapsedTime: 0 });
      }
    }
    if (st) {
      if (changed) { st.judged = false; if (st.promoted) { st.promoted = false; this.host.unpromote?.(el); } }
      if (!st.anims.length && !st.trans.size) { this.states.delete(el); if (st.promoted) this.host.unpromote?.(el); return; }
      st.cs = cs; st.base = new Map(); st.applied = new Set();
      if (st.promoted) this.hold(el, st, this.heldShadow.has(st));
      else this.apply(el, st, now);
    }
  }

  newState(): ElState { return { anims: [], names: 'none', trans: new Map(), cs: null, base: new Map(), applied: new Set() }; }

  buildFrames(a: Anim, kf: Keyframes, el: CElement, cs: ComputedStyle, parent: ComputedStyle | null) {
    const ctx = { fontSize: cs.fontSize, rootFontSize: this.host.styles.rootFontSize, vw: this.host.vw, vh: this.host.vh };
    const env = { ctx, parent, isRoot: false };
    const byOffset = new Map<number, Frame>();
    const keys = new Set<Key>();
    for (const f of kf.frames) {
      for (const off of f.offsets) {
        let fr = byOffset.get(off);
        if (!fr) { fr = { offset: off, values: new Map(), easing: f.easing ?? null }; byOffset.set(off, fr); }
        const tmp = Object.assign(Object.create(Object.getPrototypeOf(cs)), cs) as ComputedStyle;
        for (const d of f.decls) {
          if (d.name === 'animation-timing-function') continue;
          const v = substituteVars(d.value, n => cs.vars.get(n));
          if (v == null) continue;
          for (const [ln, lv] of expand(d.name, v)) {
            const key = PROP_KEY[ln];
            if (!key || NOT_ANIMATABLE.has(key as string)) continue;
            if (!applyLonghand(tmp, ln, lv, env)) continue;
            let val = tmp[key];
            if (typeof val === 'string' && /currentcolor/i.test(val)) val = val.replace(/currentcolor/gi, tmp.color);
            fr.values.set(key, val);
            keys.add(key);
          }
        }
      }
    }
    a.frames = [...byOffset.values()].sort((x, y) => x.offset - y.offset);
    a.keys = [...keys];
    void el;
  }

  /** Write current values into the element's computed style. Returns true while anything is still running. */
  apply(el: CElement, st: ElState, now: number): boolean {
    let cs = st.cs!;
    const base = (k: Key) => { if (!st.base.has(k)) st.base.set(k, cs[k]); return st.base.get(k); };
    const out = new Map<Key, Val>();
    let running = false;
    // transitions first, animations override them (CSS cascade: animations beat transitions? transitions win over animations)
    for (const a of st.anims) {
      const r = this.sampleAnim(el, a, now, base);
      if (r.running) running = true;
      for (const [k, v] of r.values) out.set(k, v);
    }
    for (const [k, t] of st.trans) {
      const el2 = now - t.start - t.delay;
      if (el2 < 0) { out.set(k, t.from); running = true; continue; }
      if (!t.done && el2 >= 0 && t.delay > 0 && el2 - (now - this.lastNow) < 0) this.queue(el, 'transitionstart', { propertyName: t.css, elapsedTime: 0 });
      const p = t.duration > 0 ? Math.min(1, el2 / t.duration) : 1;
      if (p >= 1) {
        st.trans.delete(k);
        this.queue(el, 'transitionend', { propertyName: t.css, elapsedTime: t.duration / 1000 });
        continue;
      }
      out.set(k, interpolate(t.from, t.to, ease(t.easing, p), k));
      running = true;
    }
    let layout = false, scChange = false, inherited = false;
    const restoreKeys = [...st.applied].filter(k => !out.has(k));
    if (out.size || restoreKeys.length) { cs = this.own(el, st); styleWritten(cs, [...out.keys(), ...restoreKeys] as string[]); this.host.styleWrittenTo?.(el); }
    for (const k of restoreKeys) { (cs as unknown as Record<string, Val>)[k as string] = base(k); st.applied.delete(k); if (!PAINT_ONLY.has(k as string)) layout = true; if (SC_KEYS.has(k as string)) scChange = true; if (INHERITS.has(k as string)) inherited = true; }
    for (const [k, v] of out) {
      base(k);
      if (INHERITS.has(k as string)) inherited = true;
      if (!st.applied.has(k)) { st.applied.add(k); if (SC_KEYS.has(k as string)) scChange = true; }
      (cs as unknown as Record<string, Val>)[k as string] = v;
      if (!PAINT_ONLY.has(k as string)) layout = true;
    }
    if (inherited) this.host.inheritedWritten?.(el);
    if (layout || scChange) this.host.invalidateLayout(el); else if (out.size || restoreKeys.length) this.host.invalidatePaint();
    if (!running && !st.anims.some(a => !a.done || a.fill === 'forwards' || a.fill === 'both') && !st.trans.size) {
      if (!st.anims.length) this.states.delete(el);
    }
    return running;
  }

  sampleAnim(el: CElement, a: Anim, now: number, base: (k: Key) => Val): { values: Map<Key, Val>; running: boolean } {
    const values = new Map<Key, Val>();
    if (a.paused && a.startedFired) return { values: a.done ? values : values, running: false };
    const t = now - a.start - a.delay;
    const total = a.duration * a.iterations;
    let local: number | null;
    let running = true;
    if (t < 0) {
      local = a.fill === 'backwards' || a.fill === 'both' ? dirLocal(a, 0, 0) : null;
    } else {
      if (!a.startedFired) { a.startedFired = true; this.queue(el, 'animationstart', { animationName: a.name, elapsedTime: 0 }); }
      if (t >= total) {
        if (!a.done) { a.done = true; this.queue(el, 'animationend', { animationName: a.name, elapsedTime: total / 1000 }); }
        running = false;
        if (a.fill === 'forwards' || a.fill === 'both') {
          const it = a.iterations;
          const lastIter = it === 0 ? 0 : Math.ceil(it) - 1;
          const frac = it === 0 ? 0 : it - lastIter;
          local = dirLocal(a, lastIter, frac === 0 ? 1 : frac);
        } else local = null;
      } else {
        const prog = a.duration > 0 ? t / a.duration : 0;
        const iter = Math.floor(prog);
        if (iter > a.lastIteration) { a.lastIteration = iter; this.queue(el, 'animationiteration', { animationName: a.name, elapsedTime: (iter * a.duration) / 1000 }); }
        local = dirLocal(a, iter, prog - iter);
      }
    }
    if (local == null) return { values, running };
    for (const k of a.keys) {
      // keyframes with this property, plus implicit 0%/100% from the base style
      const fr = a.frames.filter(f => f.values.has(k));
      const pts: { off: number; v: Val; easing: string | null }[] = fr.map(f => ({ off: f.offset, v: f.values.get(k), easing: f.easing }));
      if (!pts.length || pts[0].off > 0) pts.unshift({ off: 0, v: base(k), easing: null });
      if (pts[pts.length - 1].off < 1) pts.push({ off: 1, v: base(k), easing: null });
      let i = 0;
      while (i < pts.length - 2 && local >= pts[i + 1].off) i++;
      const p0 = pts[i], p1 = pts[i + 1];
      const span = p1.off - p0.off;
      const lp = span > 0 ? Math.max(0, Math.min(1, (local - p0.off) / span)) : 1;
      values.set(k, interpolate(p0.v, p1.v, ease(p0.easing ?? a.easing, lp), k));
    }
    return { values, running };
  }

  lastNow = 0;
  /** Advance everything to `now`; returns true while something still animates. */
  tick(now: number): boolean {
    let any = false;
    for (const [el, st] of [...this.states]) {
      if (!el.isConnected || !st.cs) { this.states.delete(el); continue; }
      if (st.cs !== el.computed) continue; // restyle pending: onStyle re-applies
      if (st.promoted) continue;
      if (this.apply(el, st, now)) any = true;
      if (!st.anims.length && !st.trans.size) this.states.delete(el);
    }
    this.lastNow = now;
    this.flushEvents();
    return any;
  }

  /** Playwright's `animations: "disabled"`: finish finite animations and transitions, cancel infinite ones. */
  finishAll() {
    const far = this.host.now() + 1e9;
    for (const [el, st] of [...this.states]) {
      if (!st.cs) continue;
      if (st.promoted) { st.promoted = false; st.judged = true; this.host.unpromote?.(el); }
      for (const a of st.anims) if (a.iterations === Infinity) { a.iterations = 0; a.fill = 'none'; }
      this.apply(el, st, far);
      for (const a of st.anims) a.start = -1e12;
    }
    this.flushEvents();
  }

  queue(el: CElement, type: string, init: Record<string, unknown>) {
    this.pendingEvents.push(() => this.host.fire(el, type, { bubbles: true, ...init, pseudoElement: '' }));
  }
  flushEvents() {
    const evs = this.pendingEvents.splice(0);
    for (const f of evs) f();
  }
}

/** The computed keys a transition-property list names (with those of transitions already running). */
const transKeys = new Map<string, Key[]>();
function transitionKeys(list: string, props: string[], st: ElState | undefined): Key[] {
  let k = transKeys.get(list);
  if (!k) {
    const all = props.includes('all');
    k = (Object.keys(new ComputedStyle()) as Key[]).filter(x => !NOT_ANIMATABLE.has(x as string) && (all || props.includes(cssName(x as string))));
    transKeys.set(list, k);
  }
  if (!st?.trans.size) return k;
  const more = [...st.trans.keys()].filter(x => !k!.includes(x));
  return more.length ? [...k, ...more] : k;
}

function dirLocal(a: Anim, iter: number, frac: number): number {
  const d = a.direction;
  const rev = d === 'reverse' || (d === 'alternate' && iter % 2 === 1) || (d === 'alternate-reverse' && iter % 2 === 0);
  return rev ? 1 - frac : frac;
}

function time(v: string): number {
  const m = /^(-?[\d.]+)(ms|s)$/.exec(v.trim());
  if (!m) return 0;
  return m[2] === 's' ? parseFloat(m[1]) * 1000 : parseFloat(m[1]);
}

const cssNames = new Map<string, string>();
function cssName(k: string) {
  let n = cssNames.get(k);
  if (n === undefined) { n = k.replace(/[A-Z]/g, c => '-' + c.toLowerCase()).replace(/^webkit-/, '-webkit-'); cssNames.set(k, n); }
  return n;
}

function same(a: Val, b: Val): boolean {
  if (a === b) return true;
  if (a && b && typeof a === 'object' && typeof b === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

// ---------------- interpolation ----------------

function interpolable(a: Val, b: Val, key?: Key): boolean {
  if (typeof a === 'number' && typeof b === 'number') return true;
  if (typeof a === 'string' && typeof b === 'string') {
    if (parseColor(a) && parseColor(b)) return true;
    if ((a === 'none' || b === 'none') && (isTransformList(a) || isTransformList(b))) return true;
    // transform lists of different shapes interpolate through their matrices
    if (key === 'transform' && isTransformish(a) && isTransformish(b)) return true;
    return tokens(a).shape === tokens(b).shape && /\d/.test(a);
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') return Object.keys(a).join() === Object.keys(b).join();
  return false;
}

function interpolate(a: Val, b: Val, p: number, key: Key): Val {
  if (p <= 0) return a;
  if (p >= 1) return b;
  if (typeof a === 'number' && typeof b === 'number') {
    const v = a + (b - a) * p;
    return key === 'opacity' || key === 'fillOpacity' || key === 'strokeOpacity' ? Math.max(0, Math.min(1, v)) : v;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    const ca = parseColor(a), cb = parseColor(b);
    if (ca && cb) return rgbaString(mix(ca, cb, p, 'srgb'));
    if (a === 'none' && isTransformList(b)) return lerpTokens(identityOf(b), b, p) ?? b;
    if (b === 'none' && isTransformList(a)) return lerpTokens(a, identityOf(a), p) ?? a;
    const r = lerpTokens(a, b, p);
    if (r != null) return r;
    if (key === 'transform' && isTransformish(a) && isTransformish(b)) return mixTransform(a, b, p);
    return p < 0.5 ? a : b;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(b as object)) {
      const x = (a as Record<string, unknown>)[k], y = (b as Record<string, unknown>)[k];
      o[k] = typeof x === 'number' && typeof y === 'number' ? x + (y - x) * p : p < 0.5 ? x : y;
    }
    return o;
  }
  return p < 0.5 ? a : b;
}

/** A transform list, or the matrix interpolation between two (see mixTransform). */
function isTransformish(s: string) { return s !== 'none' && (s.startsWith(MIX) || isTransformList(s)); }
/**
 * Interpolation between two transform lists whose functions differ. Percentages need the element's box, so the
 * value keeps both ends and the progress and the painter interpolates their decomposed matrices (CSS Transforms 1, 2D):
 * `-cv-mix <p> <length of from>|<from><to>`.
 */
export const MIX = '-cv-mix ';
function mixTransform(a: string, b: string, p: number): string { return `${MIX}${Math.round(p * 1e6) / 1e6} ${a.length}|${a}${b}`; }
function isTransformList(s: string) { return /^(\s*[a-zA-Z0-9]+\([^)]*\)\s*)+$/.test(s); }
function identityOf(t: string): string {
  return t.replace(/([a-zA-Z0-9]+)\(([^)]*)\)/g, (_m, fn: string, args: string) => {
    const f = fn.toLowerCase();
    const n = args.split(',').length;
    if (f.startsWith('scale')) return `${fn}(${Array(n).fill('1').join(', ')})`;
    if (f === 'matrix') return 'matrix(1, 0, 0, 1, 0, 0)';
    return `${fn}(${args.replace(/-?[\d.]+(e-?\d+)?/g, '0')})`;
  });
}

const NUM = /-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g;
function tokens(s: string) { return { nums: (s.match(NUM) ?? []).map(Number), shape: s.replace(NUM, '#') }; }
function lerpTokens(a: string, b: string, p: number): string | null {
  const ta = tokens(a), tb = tokens(b);
  if (ta.shape !== tb.shape) return null;
  let i = 0;
  return b.replace(NUM, () => { const v = ta.nums[i] + (tb.nums[i] - ta.nums[i]) * p; i++; return String(Math.round(v * 1e4) / 1e4); });
}

// ---------------- easing ----------------

function ease(fn: string, t: number): number {
  const f = fn.trim().toLowerCase();
  switch (f) {
    case 'linear': return t;
    case 'ease': return bezier(0.25, 0.1, 0.25, 1, t);
    case 'ease-in': return bezier(0.42, 0, 1, 1, t);
    case 'ease-out': return bezier(0, 0, 0.58, 1, t);
    case 'ease-in-out': return bezier(0.42, 0, 0.58, 1, t);
    case 'step-start': return t > 0 ? 1 : 0;
    case 'step-end': return t >= 1 ? 1 : 0;
  }
  let m = /^cubic-bezier\(([^)]*)\)$/.exec(f);
  if (m) { const [x1, y1, x2, y2] = m[1].split(',').map(Number); return bezier(x1, y1, x2, y2, t); }
  m = /^steps\(\s*(\d+)\s*(?:,\s*([a-z-]+))?\s*\)$/.exec(f);
  if (m) {
    const n = parseInt(m[1], 10), pos = m[2] ?? 'end';
    const jumps = pos === 'jump-none' ? n - 1 : pos === 'jump-both' ? n + 1 : n;
    let step = Math.floor(t * n);
    if (pos === 'start' || pos === 'jump-start' || pos === 'jump-both') step++;
    if (t >= 1) step = pos === 'jump-none' ? n - 1 : jumps;
    return Math.min(1, step / jumps);
  }
  if (f.startsWith('linear(')) return t;
  return bezier(0.25, 0.1, 0.25, 1, t);
}

function bezier(x1: number, y1: number, x2: number, y2: number, t: number): number {
  if (t <= 0) return 0; if (t >= 1) return 1;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const sx = (u: number) => ((ax * u + bx) * u + cx) * u;
  const sy = (u: number) => ((ay * u + by) * u + cy) * u;
  const dx = (u: number) => (3 * ax * u + 2 * bx) * u + cx;
  let u = t;
  for (let i = 0; i < 8; i++) { const e = sx(u) - t; if (Math.abs(e) < 1e-6) break; const d = dx(u); if (Math.abs(d) < 1e-6) break; u -= e / d; }
  if (u < 0 || u > 1 || Math.abs(sx(u) - t) > 1e-5) { let lo = 0, hi = 1; u = t; for (let i = 0; i < 40; i++) { const x = sx(u); if (Math.abs(x - t) < 1e-7) break; if (x < t) lo = u; else hi = u; u = (lo + hi) / 2; } }
  return sy(u);
}
