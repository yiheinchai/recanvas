import { useEffect, useState } from 'react';

const PLANS = [
  { name: 'Seed', monthly: 0, about: 'For a windowsill.', points: ['3 plants', 'Watering reminders', 'Light guide'] },
  { name: 'Grow', monthly: 6, about: 'For a full living room.', points: ['Unlimited plants', 'Watering reminders', 'Light guide', 'Photo diary'], best: true },
  { name: 'Forest', monthly: 14, about: 'For offices and greenhouses.', points: ['Everything in Grow', 'Shared rooms', 'Sensor support', 'Priority help'] },
];

export function App() {
  const [yearly, setYearly] = useState(false);
  const [dark, setDark] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  useEffect(() => { document.documentElement.classList.toggle('dark', dark); }, [dark]);
  return (
    <div className="min-h-screen bg-linear-to-b from-brand-50 to-white text-slate-900 antialiased dark:from-slate-950 dark:to-slate-900 dark:text-slate-100">
      <nav className="sticky top-0 z-10 border-b border-slate-900/10 bg-white/80 backdrop-blur dark:border-white/10 dark:bg-slate-950/80">
        <div className="mx-auto flex max-w-5xl items-center gap-6 px-6 py-3">
          <span className="flex items-center gap-2 text-lg font-semibold tracking-tight"><span className="size-3 rounded-full bg-brand-500 ring-4 ring-brand-500/20" />Fernly</span>
          <a href="#plans" className="hidden text-sm text-slate-600 hover:text-slate-900 sm:block dark:text-slate-400 dark:hover:text-white">Plans</a>
          <a href="#compare" className="hidden text-sm text-slate-600 hover:text-slate-900 sm:block dark:text-slate-400 dark:hover:text-white">Compare</a>
          <button onClick={() => setDark(!dark)} className="ml-auto rounded-full border border-slate-900/10 px-3 py-1.5 text-sm font-medium transition-colors hover:bg-slate-900/5 dark:border-white/20 dark:hover:bg-white/10">{dark ? 'Light' : 'Dark'}</button>
        </div>
      </nav>
      <header className="mx-auto max-w-3xl px-6 pt-16 pb-10 text-center">
        <p className="inline-flex rounded-full bg-brand-500/10 px-3 py-1 text-xs font-semibold tracking-wide text-brand-600 uppercase ring-1 ring-brand-500/30 ring-inset dark:text-brand-500">Spring prices</p>
        <h1 className="mt-5 text-4xl font-bold tracking-tight text-balance sm:text-5xl">Keep every plant you bring home</h1>
        <p className="mx-auto mt-4 max-w-xl text-lg text-pretty text-slate-600 dark:text-slate-400">Fernly tells you when to water, where to put the pot and what that brown edge means.</p>
        <label className="mt-8 inline-flex cursor-pointer items-center gap-3 text-sm font-medium">
          Monthly
          <input type="checkbox" checked={yearly} onChange={e => setYearly(e.target.checked)} className="peer sr-only" />
          <span className="relative h-6 w-11 rounded-full bg-slate-300 transition-colors peer-checked:bg-brand-500 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-brand-600 after:absolute after:top-1 after:left-1 after:size-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:after:translate-x-5" />
          Yearly
        </label>
      </header>
      <main id="plans" className="mx-auto grid max-w-5xl gap-6 px-6 pb-16 md:grid-cols-3">
        {PLANS.map(p => (
          <section key={p.name} data-testid={p.name} className={`group relative flex flex-col rounded-2xl bg-white p-6 shadow-sm ring-1 transition hover:-translate-y-1 hover:shadow-xl dark:bg-slate-900 ${p.best ? 'ring-2 ring-brand-500' : 'ring-slate-900/10 dark:ring-white/10'}`}>
            {p.best && <span className="absolute -top-3 right-6 rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold text-white">Most chosen</span>}
            <h2 className="text-lg font-semibold">{p.name}</h2>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{p.about}</p>
            <p className="mt-5 flex items-baseline gap-1"><span className="text-4xl font-bold tracking-tight tabular-nums">£{yearly ? p.monthly * 10 : p.monthly}</span><span className="text-sm text-slate-500">/{yearly ? 'year' : 'month'}</span></p>
            <ul className="mt-6 flex-1 space-y-3 text-sm">
              {p.points.map(t => (
                <li key={t} className="flex gap-3">
                  <svg viewBox="0 0 20 20" className="size-5 shrink-0 fill-brand-500"><path fillRule="evenodd" d="M16.7 5.3a1 1 0 0 1 0 1.4l-8 8a1 1 0 0 1-1.4 0l-4-4a1 1 0 1 1 1.4-1.4L8 12.6l7.3-7.3a1 1 0 0 1 1.4 0z" clipRule="evenodd" /></svg>
                  {t}
                </li>
              ))}
            </ul>
            <button onClick={() => setChosen(p.name)} className={`mt-8 rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 ${p.best ? 'bg-brand-600 text-white hover:bg-brand-500' : 'bg-slate-900/5 hover:bg-slate-900/10 dark:bg-white/10 dark:hover:bg-white/20'}`}>{chosen === p.name ? 'Chosen' : `Choose ${p.name}`}</button>
          </section>
        ))}
      </main>
      <section id="compare" className="mx-auto max-w-5xl px-6 pb-24">
        <h2 className="text-2xl font-bold tracking-tight">Compare</h2>
        <div className="mt-6 overflow-x-auto rounded-xl ring-1 ring-slate-900/10 dark:ring-white/10">
          <table className="w-full min-w-xl text-left text-sm">
            <thead className="bg-slate-900/5 text-xs uppercase dark:bg-white/5"><tr><th className="px-4 py-3">Feature</th>{PLANS.map(p => <th key={p.name} className="px-4 py-3">{p.name}</th>)}</tr></thead>
            <tbody className="divide-y divide-slate-900/10 dark:divide-white/10">
              {[['Plants', '3', '∞', '∞'], ['Rooms', '1', '5', '∞'], ['People', '1', '2', '50'], ['Sensors', '–', '–', 'Yes']].map(r => <tr key={r[0]} className="even:bg-slate-900/[.02]">{r.map((c, i) => <td key={i} className="px-4 py-3 first:font-medium">{c}</td>)}</tr>)}
            </tbody>
          </table>
        </div>
      </section>
      <footer className="border-t border-slate-900/10 py-8 text-center text-sm text-slate-500 dark:border-white/10">{chosen ? `You chose ${chosen}.` : 'Nothing chosen yet.'}</footer>
    </div>
  );
}
