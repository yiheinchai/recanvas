// One page with a button for each kind of work the harness times.
import { memo, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const rand = (seed: number) => { let s = seed; return () => (s = (s * 16807) % 2147483647) / 2147483647; };
const Cell = memo(function Cell({ v }: { v: number }) { return <td className={v > 50 ? 'up' : 'down'}>{v.toFixed(1)}</td>; });
const Row = memo(function Row({ i, tick }: { i: number; tick: number }) {
  const r = rand(i * 31 + tick * 977 + 1); r();
  return <tr><th>Row {i}</th>{Array.from({ length: 6 }, (_, k) => <Cell key={k} v={r() * 100} />)}</tr>;
});
function Table({ rows, tick }: { rows: number; tick: number }) { return <table><tbody>{Array.from({ length: rows }, (_, i) => <Row key={i} i={i} tick={tick} />)}</tbody></table>; }

/** Boxes placed with left and top (laid out every frame) or with a transform. */
function Boxes({ n, by }: { n: number; by: 'left' | 'transform' }) {
  const [t, setT] = useState(0);
  useEffect(() => { let id = 0; const step = (now: number) => { setT(now); id = requestAnimationFrame(step); }; id = requestAnimationFrame(step); return () => cancelAnimationFrame(id); }, []);
  return <div className="stage" data-testid="stage">{Array.from({ length: n }, (_, i) => {
    const x = 340 + 320 * Math.sin(t / 900 + i), y = 200 + 180 * Math.cos(t / 700 + i * 1.7);
    return <div key={i} className="dot" style={by === 'left' ? { left: x, top: y } : { transform: `translate(${x}px, ${y}px)` }}>{i}</div>;
  })}</div>;
}
function App() {
  const [rows, setRows] = useState(0), [tick, setTick] = useState(0), [dark, setDark] = useState(false), [boxes, setBoxes] = useState<'left' | 'transform' | null>(null), [css, setCss] = useState(false), [open, setOpen] = useState(false);
  return (
    <div className={dark ? 'page dark' : 'page'}>
      <h1>Benchmarks</h1>
      <nav>
        <button onClick={() => setRows(rows ? 0 : 1000)}>{rows ? 'Clear' : 'Create'}</button>
        <button onClick={() => setTick(tick + 1)}>Update</button>
        <button onClick={() => setDark(!dark)}>Theme</button>
        <button onClick={() => setOpen(!open)}>Dialog</button>
        <button onClick={() => setBoxes(boxes ? null : 'left')}>Move by position</button>
        <button onClick={() => setBoxes(boxes ? null : 'transform')}>Move by transform</button>
        <button onClick={() => setCss(!css)}>CSS animation</button>
      </nav>
      {boxes && <Boxes n={300} by={boxes} />}
      {css && <div className="stage">{Array.from({ length: 300 }, (_, i) => <div key={i} className="dot spin" style={{ left: (i % 25) * 28, top: Math.floor(i / 25) * 30, animationDelay: `${-i * 37}ms` }}>{i}</div>)}</div>}
      <Table rows={rows} tick={tick} />
      {open && <div className="veil"><div className="dialog"><h2>Dialog</h2><p>Over everything else.</p></div></div>}
    </div>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
