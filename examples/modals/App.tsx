import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** A modal in a portal, written by hand: it traps focus, closes on Escape or a click outside, and gives focus back. */
function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    document.body.classList.add('locked');
    ref.current?.querySelector<HTMLElement>('input, button')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key !== 'Tab' || !ref.current) return;
      const all = [...ref.current.querySelectorAll<HTMLElement>('input, button')], last = all[all.length - 1];
      if (e.shiftKey && document.activeElement === all[0]) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); all[0].focus(); }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); document.body.classList.remove('locked'); before?.focus(); };
  }, [onClose]);
  return createPortal(
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-label={title}><h2>{title}</h2>{children}</div>
    </div>, document.body);
}

/** A menu placed by measuring its button. */
function Menu({ anchor, onClose, onPick }: { anchor: HTMLElement; onClose: () => void; onPick: (what: string) => void }) {
  const [at, setAt] = useState({ left: 0, top: 0 });
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const a = anchor.getBoundingClientRect(), m = ref.current!.getBoundingClientRect();
    setAt({ left: a.right - m.width + window.scrollX, top: a.bottom + 4 + window.scrollY });
  }, [anchor]);
  useEffect(() => {
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose(); };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [anchor, onClose]);
  return createPortal(<div ref={ref} className="menu" role="menu" style={at}>{['Rename', 'Duplicate', 'Delete'].map(t => <button key={t} role="menuitem" onClick={() => onPick(t)}>{t}</button>)}</div>, document.body);
}

export function App() {
  const [files, setFiles] = useState(['Budget.xlsx', 'Holiday.jpg', 'Letter.docx']);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState<{ at: HTMLElement; i: number } | null>(null);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const [clicks, setClicks] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const [answer, setAnswer] = useState('');
  const next = useRef(0);
  const toast = (text: string) => { const id = next.current++; setToasts(t => [...t, { id, text }]); setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 4000); };
  const close = useCallback(() => setRenaming(null), []), closeMenu = useCallback(() => setMenu(null), []);
  return (
    <main onClick={() => setClicks(c => c + 1)}>
      <h1>Files</h1>
      <p>Clicks that reached this page, portals included: <b data-testid="clicks">{clicks}</b></p>
      <div className="toolbar">
        <button onClick={() => dialog.current!.showModal()}>Native dialog</button>
        <button popoverTarget="help">Native popover</button>
        <button onClick={() => toast('Saved.')}>Show a toast</button>
      </div>
      <ul className="files">
        {files.map((f, i) => <li key={f}>{f}<button aria-label={`Actions for ${f}`} aria-haspopup="menu" onClick={e => { const at = e.currentTarget; setMenu(m => (m?.i === i ? null : { at, i })); }}>⋯</button></li>)}
      </ul>
      {answer && <p role="status">The dialog returned “{answer}”.</p>}
      <dialog ref={dialog} onClose={e => setAnswer(e.currentTarget.returnValue || 'nothing')} aria-label="Empty the bin?">
        <form method="dialog"><h2 style={{ marginTop: 0 }}>Empty the bin?</h2><p>This is the browser’s own <code>dialog</code> element.</p><div className="end"><button value="no">No</button><button value="yes" className="primary">Yes</button></div></form>
      </dialog>
      <div id="help" popover="auto">A popover closes when you click elsewhere.</div>
      {menu && <Menu anchor={menu.at} onClose={closeMenu} onPick={what => {
        const i = menu.i; setMenu(null);
        if (what === 'Rename') { setDraft(files[i]); setRenaming(i); }
        else if (what === 'Duplicate') setFiles(fs => [...fs.slice(0, i + 1), `Copy of ${fs[i]}`, ...fs.slice(i + 1)]);
        else { setFiles(fs => fs.filter((_, k) => k !== i)); toast(`${files[i]} deleted.`); }
      }} />}
      {renaming !== null && (
        <Modal title="Rename" onClose={close}>
          <form onSubmit={e => { e.preventDefault(); setFiles(fs => fs.map((f, i) => (i === renaming ? draft : f))); toast('Renamed.'); close(); }}>
            <input value={draft} onChange={e => setDraft(e.target.value)} aria-label="New name" />
            <div className="end"><button type="button" onClick={close}>Cancel</button><button className="primary">Rename</button></div>
          </form>
        </Modal>
      )}
      {createPortal(<div className="toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className="toast">{t.text}</div>)}</div>, document.body)}
    </main>
  );
}
