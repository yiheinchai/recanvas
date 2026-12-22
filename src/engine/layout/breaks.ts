// Where a line may break between two characters without a space.
//
// Browsers use the Unicode line breaking rules with changes of their own (a table for pairs of ASCII characters). The
// table here holds what Chromium and Safari do for every pair of the classes below, read off them.

import { viewRoot } from '../host';

/** Each class is named by its first character, and lists the others that behave the same. */
const CLASSES = ['1@A^_`a', '!}', '"', '#&*=>~', '$', '%', '):;]', '+\\', ',.', '-', '/', '<', '?', '|', '–‐', '\u3000', '—', '…', 'っ', '£', '°‰′″℃℉', '•', '❤', '\u00a0', '\u200b', '([{', '´', '„‚', "'", '\u2011\u202f', '’', '“', '\u2060\ufeff'];
/** Class of the first character: classes of the second one that a line may start with. */
const AFTER: Record<string, string> = {
  '1': '—っ❤´', '!': '<(—っ£°•❤´„', '"': '<(', '#': '<(—っ❤´', '$': '—£°´„', '%': '<(—っ£°❤´„', ')': '<(—っ£°❤´„', '+': '<(—£°´„', ',': '<(—っ£°❤´„',
  '-': '1"#%+-<|(\'—っ£°•❤\u00a0´„\u2011', '/': '—っ£°•❤´„', '<': '—っ❤´', '?': '1#$%+-<|(—っ£°•❤´„', '|': '<(—っ£°•❤\u00a0´„\u2011',
  '–': '1#$%+<(—っ£°•❤\u00a0´„\u2011', '\u3000': '1#$%+<(—っ£°•❤\u00a0´„\u2011', '—': '1#$%+<(っ£°•❤´„', '…': '1#$%+<(—っ£°•❤´„', 'っ': '1#$+<(—っ£•❤´„',
  '£': '$%+(—£°´„', '°': '$%+(—っ£°❤´„', '•': '—っ❤´', '❤': '1#$+<(—っ£•❤´„',
};
const CLASS = new Map<string, string>();
for (const c of CLASSES) for (const x of c) CLASS.set(x, c[0]);
for (const x of 'bcdefghijklmnopqrstuvwxyzBCDEFGHIJKLMNOPQRSTUVWXYZ023456789') CLASS.set(x, '1');
for (const x of 'ぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶー') CLASS.set(x, 'っ');
for (const x of '、。，．：；？！・‥〜゠々〻ゝゞヽヾ') CLASS.set(x, '…');

const WIDE = /[\u2E80-\u2FFF\u3003-\u3007\u3012-\u3013\u3020-\u303F\u3040-\uA4CF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{1F000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;
function classOf(ch: string): string {
  let c = CLASS.get(ch);
  if (c) return c;
  c = /\p{Ps}/u.test(ch) ? '´' : /\p{Pe}/u.test(ch) ? '…' : /\p{Pi}/u.test(ch) ? '“' : /\p{Pf}/u.test(ch) ? '’' : /\p{Sc}|±/u.test(ch) ? '£' : /\p{Zs}|\u00ad|\p{Pd}/u.test(ch) ? '–' : WIDE.test(ch) ? '❤' : '•';
  CLASS.set(ch, c);
  return c;
}

/** `word-break: break-all`: the classes no line ends with, and those no line starts with. */
const HOLDS_NEXT = '"\u00a0(´„\'\u2011’“\u2060', HOLDS_PREV = '"!%),/?–\u3000…°\u200b\'\u2011’“\u2060';
/** A hyphen or dash that starts a word is its sign, or a bullet. */
const HYPHEN = /[\u2010\u2013]/;

let safari: boolean | null = null;
/** Safari's rules differ in a few pairs: it breaks before a closing bracket after a hyphen, and not before small kana. */
function safariRules(): boolean {
  if (safari != null) return safari;
  const root = typeof document === 'undefined' ? null : viewRoot();
  if (!root) return false;
  const d = document.createElement('div');
  d.style.cssText = 'position:absolute;visibility:hidden;width:0;font:16px/20px monospace;white-space:normal;word-break:normal';
  d.textContent = 'x-)x';
  root.appendChild(d);
  safari = d.offsetHeight > 30;
  d.remove();
  return safari;
}

/** Marks and joiners that belong to the character before them. */
const JOINS = /[\p{M}\u200d\ufe0f\u{1F3FB}-\u{1F3FF}]/u;
/** Scripts written without spaces between words. */
const DICTIONARY = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF]/;
let words: Intl.Segmenter | null = null;

/** The indices `i` with a possible break between `text[i - 1]` and `text[i]` (breaks at spaces are the caller's). */
export function breakOpportunities(text: string, wordBreak: string): Set<number> {
  const out = new Set<number>();
  const all = wordBreak === 'break-all', keep = wordBreak === 'keep-all';
  // `start`: the character before `prev` is a space or nothing; `alnum`: it is a letter or digit
  let prev = '', prevChar = '', start = true, alnum = false, flags = 0;
  for (let i = 0; i < text.length;) {
    const ch = String.fromCodePoint(text.codePointAt(i)!), at = i;
    i += ch.length;
    if (ch === ' ' || ch === '\n') { prev = prevChar = ' '; continue; }
    if (prev && prev !== ' ' && ch > '\u007f' && JOINS.test(ch)) { if (ch === '\u200d') prev = '\u2060'; continue; }
    let c = classOf(ch);
    if (all && (c === '1' ? /[A-Za-z0-9]/.test(ch) : c === '•' && /[\p{L}\p{N}]/u.test(ch))) c = '❤';
    else if (keep && (c === '❤' || c === 'っ') && /\p{L}|ー/u.test(ch)) c = '1';
    const flag = ch >= '\u{1F1E6}' && ch <= '\u{1F1FF}';
    flags = flag ? flags + 1 : 0;
    if (prev && prev !== ' ' && !(flag && flags % 2 === 0)) {
      let can = prev === '\u200b' || (all ? !HOLDS_NEXT.includes(prev) && !HOLDS_PREV.includes(c) : !!AFTER[prev]?.includes(c));
      if (can && !all) {
        // a sign belongs to what follows it
        if (prev === '-' && /\d/.test(ch) && !alnum) can = false;
        else if (HYPHEN.test(prevChar) && start && c !== '❤' && !/\d/.test(ch) && !safariRules()) can = false;
        else if (c === 'っ' && safariRules()) can = false;
      } else if (all) { /* as it is */ } else if (prev === '-' && '!$)/?'.includes(c)) can = safariRules();
      else if (prev === 'っ' && (c === '%' || c === '°')) can = safariRules();
      if (can) out.add(at);
    }
    start = !prev || prev === ' '; alnum = /[A-Za-z0-9]/.test(prevChar);
    prev = c; prevChar = ch;
  }
  if (DICTIONARY.test(text)) {
    words ||= new Intl.Segmenter('th', { granularity: 'word' });
    for (const w of words.segment(text)) if (w.index && DICTIONARY.test(text[w.index - 1]) && DICTIONARY.test(text[w.index])) out.add(w.index);
  }
  return out;
}
