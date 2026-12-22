// A product page written with one ordinary style sheet.
import { useState } from 'react';

const FEATURES = [
  { icon: '☀', title: 'Solar powered', text: 'Two hours on a windowsill runs it for a week, even in January.' },
  { icon: '✻', title: 'Quiet by design', text: 'A brushless motor and rubber feet: 21 dB at one metre.' },
  { icon: '♻', title: 'Built to be mended', text: 'Eight screws, no glue. Every part is sold separately for ten years.' },
];
const ROWS = [
  ['Height', '31 cm'], ['Weight', '1.2 kg'], ['Battery', '4,800 mAh'], ['Noise', '21 dB'], ['Warranty', '5 years'],
];

export default function App() {
  const [count, setCount] = useState(0);
  const [open, setOpen] = useState<number | null>(0);
  return (
    <>
      <header className="bar">
        <a className="logo" href="#top">Breeze<span>.</span></a>
        <nav>
          <a href="#features">Features</a>
          <a href="#specs">Specs</a>
          <a href="#faq">Questions</a>
        </nav>
        <button className="basket" aria-label={`Basket, ${count} items`}>Basket <b>{count}</b></button>
      </header>
      <main id="top">
        <section className="hero">
          <div>
            <p className="eyebrow">New this spring</p>
            <h1>A desk fan that <em>remembers</em> the weather</h1>
            <p className="lead">Breeze learns when your room gets warm and starts before you notice. It has no app, no account and no blinking light.</p>
            <p className="actions">
              <button className="primary" onClick={() => setCount(c => c + 1)}>Add to basket</button>
              <button className="ghost" disabled={count === 0} onClick={() => setCount(0)}>Empty basket</button>
            </p>
          </div>
          <div className="picture" role="img" aria-label="A round fan"><i /><i /><i /><span className="hub" /></div>
        </section>
        <section id="features" className="features">
          {FEATURES.map(f => (
            <article key={f.title}>
              <div className="icon" aria-hidden="true">{f.icon}</div>
              <h2>{f.title}</h2>
              <p>{f.text}</p>
            </article>
          ))}
        </section>
        <section id="specs">
          <h2>Specifications</h2>
          <table>
            <thead><tr><th>Measure</th><th>Value</th></tr></thead>
            <tbody>{ROWS.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody>
          </table>
          <blockquote>“I forgot it was there, which is the nicest thing I can say about a fan.”<cite>A reader’s review</cite></blockquote>
        </section>
        <section id="faq" className="faq">
          <h2>Questions</h2>
          <ol>
            {['Does it oscillate?', 'Can I take it on a plane?', 'What is in the box?'].map((q, i) => (
              <li key={q} className={open === i ? 'open' : ''}>
                <button aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)}>{q}</button>
                {open === i && <p>{['Yes, through 70 degrees, and it can be locked facing forward.', 'Yes. The battery is under the usual limit for hand luggage.', 'The fan, a cable, a screwdriver and a spare filter.'][i]}</p>}
              </li>
            ))}
          </ol>
        </section>
      </main>
      <footer>
        <p>Breeze is an example page. <a href="https://example.com/">Nothing here is for sale</a>.</p>
      </footer>
    </>
  );
}
