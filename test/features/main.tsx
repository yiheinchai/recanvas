import { createRoot } from 'react-dom/client';
import './styles.css';
import { CASES } from './cases';

// One box of a fixed size for each feature: tests take a picture of each box in both modes.
const only = new URLSearchParams(location.search).get('only');
createRoot(document.getElementById('root')!).render(
  <main>
    {CASES.filter(c => !only || c.name === only).map(c => (
      <section key={c.name} className="case" data-case={c.name} data-group={c.group}>
        {c.css && <style>{c.css}</style>}
        {c.node}
      </section>
    ))}
  </main>,
);
