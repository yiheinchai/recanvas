import { describe, expect, test } from 'vitest';
import { pathBox, segments, vertices } from '../../src/engine/paint/path';
import { offsetIn, tiling } from '../../src/engine/paint/tiling';
import { applyMatrix, blur, filterSteps } from '../../src/engine/raster/filter';
import { formatCounter } from '../../src/engine/counters';

describe('SVG paths', () => {
  const box = (d: string) => { const b = pathBox(d); return [b.x, b.y, b.w, b.h].map(n => +n.toFixed(3)); };
  test('lines, absolute and relative', () => { expect(box('M10 10 L30 10 v20 h-20z')).toEqual([10, 10, 20, 20]); expect(box('m5,5 10,0 0,10')).toEqual([5, 5, 10, 10]); });
  test('curves reach as far as the curve, not its control points', () => { expect(box('M0 0 C0 40 40 40 40 0')).toEqual([0, 0, 40, 30]); expect(box('M0 0 Q20 40 40 0')).toEqual([0, 0, 40, 20]); });
  test('arcs, with flags written together', () => { expect(box('M0 10 A10 10 0 0 1 20 10')).toEqual([0, 0, 20, 10]); expect(box('M0 10a10 10 0 0120 0')).toEqual([0, 0, 20, 10]); });
  test('compact numbers', () => expect(segments('M.5.5-1-1')).toEqual([['M', 0.5, 0.5], ['L', -1, -1]]));
  test('directions at the corners, for markers', () => { const v = vertices('M0 0 H10 V10'); expect(v).toHaveLength(3); expect(v[1].in).toBeCloseTo(0); expect(v[1].out).toBeCloseTo(Math.PI / 2); });
});
describe('background layers', () => {
  const env = { fontSize: 16, rootFontSize: 16, vw: 1000, vh: 1000 };
  const t = (size: string, x: string, y: string, repeat = 'repeat', nat: [number, number] | null = [50, 25]) => tiling(size, x, y, repeat, 200, 100, nat, env);
  test('positions', () => { expect(offsetIn('50%', 100, env)).toBe(50); expect(offsetIn('right 10px', 100, env)).toBe(90); expect(offsetIn('left', 100, env)).toBe(0); });
  test('sizes', () => {
    expect(t('auto', '0%', '0%')).toMatchObject({ w: 50, h: 25, x: 0, y: 0 });
    expect(t('cover', '50%', '50%')).toMatchObject({ w: 200, h: 100 });
    expect(t('contain', '0%', '0%', 'no-repeat', [100, 100])).toMatchObject({ w: 100, h: 100, repX: false, repY: false });
    expect(t('50% auto', '0%', '0%')).toMatchObject({ w: 100, h: 50 });
  });
  test('space and round', () => { const s = t('60px 60px', '0%', '0%', 'space'); expect(s.stepX).toBeCloseTo(70); const r = t('60px 60px', '0%', '0%', 'round'); expect(r.w).toBeCloseTo(200 / 3); });
});
describe('filters where the canvas has none', () => {
  test('blur() keeps the amount of ink and spreads it', () => {
    const w = 21, d = new Uint8ClampedArray(w * w * 4); const mid = (10 * w + 10) * 4; for (const c of [0, 3]) d[mid + c] = 255;
    for (const [x, y] of [[9, 10], [11, 10], [10, 9], [10, 11]]) for (const c of [0, 3]) d[(y * w + x) * 4 + c] = 255;
    blur(d, w, w, 2);
    let sum = 0; for (let i = 3; i < d.length; i += 4) sum += d[i];
    expect(d[mid + 3]).toBeLessThan(120); expect(d[(10 * w + 14) * 4 + 3]).toBeGreaterThan(0); expect(Math.abs(sum - 5 * 255)).toBeLessThan(5 * 255 * 0.25);
  });
  test('grayscale and invert', () => {
    const run = (f: string, c: number[]) => { const d = new Uint8ClampedArray(c); for (const s of filterSteps(f)) if (s.kind === 'matrix') applyMatrix(d, s.m); return [...d]; };
    expect(run('invert(1)', [255, 0, 10, 255])).toEqual([0, 255, 245, 255]);
    const g = run('grayscale(1)', [255, 0, 0, 255]); expect(g[0]).toBe(g[1]); expect(g[1]).toBe(g[2]); expect(g[0]).toBeGreaterThan(50); expect(g[0]).toBeLessThan(60);
  });
  test('several functions stay in order', () => expect(filterSteps('blur(2px) drop-shadow(0 1px 2px red) saturate(2)').map(s => s.kind)).toEqual(['blur', 'shadow', 'matrix']));
});
test('counter styles', () => { expect(formatCounter(4, 'lower-roman')).toBe('iv'); expect(formatCounter(28, 'upper-alpha')).toBe('AB'); expect(formatCounter(7, 'decimal-leading-zero')).toBe('07'); expect(formatCounter(-3, 'decimal')).toBe('-3'); });
