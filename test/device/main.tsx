// A page as an installed app on a tablet or phone sees it: bars fixed to the edges, insets, fonts from elsewhere.
import { createRoot } from 'react-dom/client';
import { configure } from 'recanvas/client';
import './styles.css';

const worker = new URLSearchParams(location.search).get('worker');
if (worker) configure({ worker });

const low = 2, high = 14, boats = 9;
function App() {
  return <>
    <header><h1>Tide tables</h1></header>
    <main>
      <div className="screen" />
      <p className="range">{low}–{high} m</p>
      <p><b>{boats}</b> boats out &middot; Read at {'the'} <i>north</i> pier &middot; {3}/{40} gauges.</p>
      <p className="label">Gauges</p>
      <svg width="160" height="40"><text x="80" y="26" textAnchor="middle" fontSize="16">Mean level</text></svg>
      <div className="unknown" />
      {Array.from({ length: 40 }, (_, i) => <p key={i}>Gauge {i + 1}: {(i * 37) % 100}% of the range, {i % 7} m</p>)}
    </main>
    <nav><a href="#today">Today</a><a href="#week">Week</a><a href="#map">Map</a></nav>
  </>;
}

const start = () => createRoot(document.getElementById('root')!).render(<App />);
const own = new URLSearchParams(location.search).get('own');
// (a font made from data: no other thread can get at it)
if (own) void fetch(own).then(r => r.arrayBuffer()).then(b => { document.fonts.add(new FontFace('Sample', b, { weight: '100 900' })); start(); });
else start();
