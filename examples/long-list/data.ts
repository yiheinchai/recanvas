const WORDS = 'river lantern copper window garden thunder paper orchard velvet harbour candle meadow marble feather anchor cinder willow pebble saddle compass'.split(' ');
const NAMES = ['Ada', 'Bruno', 'Chika', 'Dara', 'Emre', 'Freya', 'Goro', 'Hana'];
const COLOURS = ['#c0563b', '#3b7dc0', '#3ba36b', '#8a54b8', '#b88a24', '#2f8f9d', '#b0416e', '#5f6b7a'];

export interface Message { id: number; from: string; colour: string; subject: string; preview: string; at: string; tag?: string }

/** The same messages every time. */
export function messages(n: number): Message[] {
  let seed = 7;
  const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k; };
  const words = (k: number) => Array.from({ length: k }, () => WORDS[rnd(WORDS.length)]).join(' ');
  return Array.from({ length: n }, (_, id) => {
    const p = rnd(NAMES.length), s = words(2 + rnd(4));
    return { id, from: NAMES[p], colour: COLOURS[p], subject: s[0].toUpperCase() + s.slice(1), preview: `${words(8 + rnd(26))}.`, at: `${String(rnd(24)).padStart(2, '0')}:${String(rnd(60)).padStart(2, '0')}`, tag: rnd(5) === 0 ? 'new' : undefined };
  });
}
