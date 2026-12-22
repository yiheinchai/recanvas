// Exercises what apps and libraries import from react-dom, with two roots in one page.
import { createContext, startTransition, Suspense, use, useActionState, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import ReactDOM, { createPortal, flushSync, unstable_batchedUpdates, useFormStatus, version } from 'react-dom';
import './styles.css';

const Theme = createContext('light');
const log: string[] = ((window as unknown as { log: string[] }).log = []);

function Tip() { return createPortal(<p data-testid="tip" onClick={() => log.push('tip')}>Portal in {useContext(Theme)}</p>, document.body); }
function Pending() { const { pending } = useFormStatus(); return <button type="submit">{pending ? 'Saving' : 'Save'}</button>; }

const later = new Promise<string>(r => setTimeout(() => r('loaded'), 200));
function Later() { return <p data-testid="later">{use(later)}</p>; }

/** A field whose state lives elsewhere (a router, a store) and comes back a moment after each key. */
function Slow() { const [v, setV] = useState(''); return <input aria-label="Slow" value={v} onChange={e => { const t = e.target.value; setTimeout(() => setV(t), 30); }} />; }

function One() {
  const [n, setN] = useState(0), [tip, setTip] = useState(false), [size, setSize] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const [saved, save, saving] = useActionState(async (_was: string, form: FormData) => { await new Promise(r => setTimeout(r, 150)); return String(form.get('note')); }, '');
  useLayoutEffect(() => { const r = box.current!.getBoundingClientRect(); setSize(`${r.width}x${r.height}`); }, []);
  useEffect(() => {
    const seen = (e: Event) => log.push(`document ${e.type} on ${(e.target as Element).localName}`);
    document.addEventListener('click', seen);
    return () => document.removeEventListener('click', seen);
  }, []);
  return (
    <Theme.Provider value="dark">
      <section>
        <h1>First root</h1>
        <div ref={box} className="box" data-testid="size">{size}</div>
        <button onClick={() => { flushSync(() => setN(n + 1)); log.push(`after flushSync ${document.querySelector('[data-testid=count]')!.textContent}`); }}>Add</button>
        <output data-testid="count">{n}</output>
        <button onClick={() => unstable_batchedUpdates(() => { setTip(!tip); })}>Tip</button>
        <button onClick={() => startTransition(() => setN(n + 10))}>Add ten</button>
        {tip && <Tip />}
        <Suspense fallback={<p data-testid="later">waiting</p>}><Later /></Suspense>
        <form action={save}><input name="note" aria-label="Note" defaultValue="hello" /><Pending /></form>
        <Slow />
        <p data-testid="saved">{saving ? '…' : saved}</p>
        <p data-testid="version">{version === ReactDOM.version ? 'same' : 'different'}</p>
      </section>
    </Theme.Provider>
  );
}
function Two({ label }: { label: string }) { useEffect(() => () => { log.push('second root unmounted'); }, []); return <section><h2>{label}</h2></section>; }

createRoot(document.getElementById('one')!).render(<One />);
const two = createRoot(document.getElementById('two')!);
two.render(<Two label="Second root" />);
Object.assign(window, { two, rerender: () => two.render(<Two label="Rendered again" />) });
