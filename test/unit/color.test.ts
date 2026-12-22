import { describe, expect, test } from 'vitest';
import { isTransparent, mix, parseColor, rgbaString } from '../../src/engine/paint/color';

const bytes = (v: string) => { const c = parseColor(v); return c && [...c.slice(0, 3).map(x => Math.round(x * 255) + 0), +c[3].toFixed(3)]; };
// (names, hsl() and the rest are the browser's to parse: the page of CSS features has those)
describe('parsing', () => {
  test.each([
    ['#f00', [255, 0, 0, 1]], ['#ff000080', [255, 0, 0, 0.502]], ['rgb(1, 2, 3)', [1, 2, 3, 1]], ['rgb(1 2 3 / 50%)', [1, 2, 3, 0.5]], ['rgba(1,2,3,.25)', [1, 2, 3, 0.25]],
    ['transparent', [0, 0, 0, 0]], ['oklch(0.627955 0.257683 29.2339)', [255, 0, 0, 1]], ['oklab(1 0 0)', [255, 255, 255, 1]], ['color-mix(in srgb, #f00 25%, #00f)', [64, 0, 191, 1]],
  ])('%s', (v, want) => expect(bytes(v)).toEqual(want));
  test.each(['', 'nocolor', '#12', 'rgb(1)'])('not a colour: %j', v => expect(parseColor(v)).toBeNull());
});
test('mixing', () => {
  const red = parseColor('#f00')!, blue = parseColor('#00f')!, clear = parseColor('transparent')!;
  expect(rgbaString(mix(red, blue, 0.5, 'srgb'))).toMatch(/^rgba?\(12[78](\.\d+)?, 0, 12[78]/);
  // (alpha is multiplied in first: fading to transparent does not go grey)
  const half = mix(red, clear, 0.5, 'srgb');
  expect(half[0]).toBeCloseTo(1); expect(half[3]).toBeCloseTo(0.5);
});
test('what shows nothing', () => { expect(isTransparent('transparent')).toBe(true); expect(isTransparent('rgba(1, 2, 3, 0)')).toBe(true); expect(isTransparent('rgb(1, 2, 3)')).toBe(false); });
