import { expect, test } from 'vitest';
import { breakOpportunities } from '../../src/engine/layout/breaks';

const cut = (t: string, wordBreak = 'normal') => { const at = [0, ...[...breakOpportunities(t, wordBreak)].sort((a, b) => a - b), t.length]; return at.slice(1).map((e, i) => t.slice(at[i], e)).join('|'); };
test.each([
  ['well-known', 'well-|known'], ['a -1 b', 'a -1 b'], ['10–20%', '10–|20%'], ['("really?").', '("really?").'], ['why?because', 'why?|because'],
  ['and/or', 'and/or'], ['f(x)', 'f(x)'], ['yes—no', 'yes|—|no'], ['wait…what', 'wait…|what'], ['a\u200bb', 'a\u200b|b'], ['a\u00a0b', 'a\u00a0b'],
  ['日本語です。はい', '日|本|語|で|す。|は|い'], ['「はい」', '「は|い」'], ['👨‍👩‍👧👍🏽🇬🇧🇫🇷', '👨‍👩‍👧|👍🏽|🇬🇧|🇫🇷'], ['e\u0301e\u0301', 'e\u0301e\u0301'],
])('%s', (text, want) => { expect(cut(text)).toBe(want); });
test('word-break', () => {
  expect(cut('abc.', 'break-all')).toBe('a|b|c.');
  expect(cut('日本 語', 'keep-all')).toBe('日本 語');
});
