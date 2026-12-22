import { useEffect, useState } from 'react';
import { Chart } from './Chart';
import styles from './App.module.css';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const WEEKS = [[120, 180, 150, 240, 210, 90, 70], [90, 140, 200, 190, 260, 130, 110]];
const STATS = [
  { name: 'Visits', value: 1060, change: 12 },
  { name: 'Sign-ups', value: 84, change: 5 },
  { name: 'Refunds', value: 6, change: -2 },
];

export function App() {
  const [week, setWeek] = useState(0);
  const [dark, setDark] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.documentElement.toggleAttribute('data-dark', dark); }, [dark]);
  return (
    <div className={styles.layout}>
      <header className={styles.header}>
        <h1 className={styles.title}>This week</h1>
        <div className={styles.segmented} role="group" aria-label="Week">
          <span className={styles.thumb} style={{ transform: `translateX(${week * 100}%)` }} />
          {['Current', 'Previous'].map((n, i) => <button key={n} className={i === week ? styles.on : undefined} aria-pressed={i === week} onClick={() => setWeek(i)}>{n}</button>)}
        </div>
        <button className={styles.icon} aria-pressed={dark} aria-label="Dark mode" onClick={() => setDark(d => !d)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        </button>
      </header>
      <div className={styles.stats}>
        {STATS.map(s => (
          <article key={s.name} className={`${styles.card} ${s.change < 0 ? styles.down : styles.up}`}>
            <h2>{s.name}</h2>
            <p className={styles.number}>{s.value.toLocaleString('en-GB')}</p>
            <p className={styles.change}>{s.change > 0 ? '+' : ''}{s.change}% on last week</p>
          </article>
        ))}
      </div>
      <section className={styles.panel}>
        <Chart values={WEEKS[week]} goal={175} labels={DAYS} />
      </section>
      <section className={styles.panel}>
        <button className={styles.disclosure} aria-expanded={open} onClick={() => setOpen(o => !o)}>
          Notes <span className={styles.chevron} aria-hidden>›</span>
        </button>
        <div className={`${styles.reveal} ${open ? styles.shown : ''}`} data-testid="notes">
          <p>Thursday was the busiest day. The dashed line is the goal of 175 visits a day.</p>
        </div>
        <div className={styles.row}>
          <button className={styles.primary} disabled={busy} onClick={() => { setBusy(true); setTimeout(() => setBusy(false), 1200); }}>{busy ? 'Refreshing' : 'Refresh'}</button>
          {busy && <span className={styles.spinner} role="status" aria-label="Loading" />}
          <span className={styles.pulse} aria-hidden />
        </div>
      </section>
    </div>
  );
}
