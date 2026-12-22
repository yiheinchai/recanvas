import { describe, expect, test } from 'vitest';
import { evalMath, parseAngle, parseLen, parseTime, resolveLen, splitComma, splitWS, substituteVars, viewportUnits } from '../../src/engine/css/values';

const ctx = { fontSize: 20, rootFontSize: 16, vw: 1000, vh: 500 };
const px = (v: string, of = 200) => { const l = parseLen(v, ctx); return l == null ? null : resolveLen(l, of); };

describe('lengths', () => {
  test.each([['12px', 12], ['1.5em', 30], ['2rem', 32], ['10vw', 100], ['10vh', 50], ['1in', 96], ['25%', 50], ['0', 0], ['-4px', -4], ['1pt', 4 / 3]])('%s', (v, n) => expect(px(v)).toBeCloseTo(n));
  test.each([['calc(100% - 20px)', 180], ['calc(2 * (1em + 4px))', 48], ['min(50%, 30px)', 30], ['max(50%, 30px)', 100], ['clamp(10px, 5%, 40px)', 10], ['calc(100% / 3)', 200 / 3], ['min(1px, calc(3px - 1em))', -17]])('%s', (v, n) => expect(px(v)).toBeCloseTo(n));
  test.each(['', 'wide', '12', '3 px', 'calc(1px +)', '#fff'])('not a length: %j', v => expect(px(v)).toBeNull());
  test('notes that a style depends on the size of the window', () => { viewportUnits.used = false; px('1em'); expect(viewportUnits.used).toBe(false); px('1vmin'); expect(viewportUnits.used).toBe(true); });
  test('numbers in math functions', () => expect(evalMath('calc(3 * 4)', ctx)).toBeTruthy());
});
describe('custom properties', () => {
  const vars: Record<string, string> = { a: '1px', b: 'var(--a) solid', empty: '' };
  const sub = (v: string) => substituteVars(v, n => vars[n.replace(/^--/, '')])?.trim() ?? null;
  test('nested', () => expect(sub('var(--b) red')).toBe('1px solid red'));
  test('fallbacks', () => { expect(sub('var(--none, 3px)')).toBe('3px'); expect(sub('var(--none, var(--a, 2px))')).toBe('1px'); });
  test('missing without a fallback makes the declaration invalid', () => expect(sub('var(--none)')).toBeNull());
});
describe('splitting', () => {
  test('keeps functions and strings whole', () => { expect(splitWS('a  b(c d) "e f"')).toEqual(['a', 'b(c d)', '"e f"']); expect(splitComma('rgb(0, 1, 2) 3px, x').map(s => s.trim())).toEqual(['rgb(0, 1, 2) 3px', 'x']); });
});
test('angles and times', () => { expect(parseAngle('0.5turn')).toBeCloseTo(180); expect(parseAngle('100grad')).toBeCloseTo(90); expect(parseTime('250ms')).toBeCloseTo(parseTime('.25s')); });
