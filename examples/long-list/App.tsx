import { memo, useDeferredValue, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { messages, type Message } from './data';

const count = Number(new URLSearchParams(location.search).get('rows') ?? 2000);
const ALL = messages(count);

const Row = memo(function Row({ m, read, onRead }: { m: Message; read: boolean; onRead: (id: number) => void }) {
  return (
    <article className={`message${read ? ' read' : ''}`} data-testid={`row-${m.id}`} onClick={() => onRead(m.id)}>
      <span className="avatar" style={{ background: m.colour }}>{m.from[0]}</span>
      <span className="subject">{m.subject}{m.tag && <span className="tag">{m.tag}</span>}</span>
      <time>{m.at}</time>
      <p className="preview">{m.preview}</p>
    </article>
  );
});

/** Every row is on the page: nothing is windowed. */
function Inbox() {
  const [q, setQ] = useState('');
  const [read, setRead] = useState<ReadonlySet<number>>(new Set());
  const query = useDeferredValue(q);
  const shown = useMemo(() => ALL.filter(m => m.subject.toLowerCase().includes(query.toLowerCase())), [query]);
  const onRead = useMemo(() => (id: number) => setRead(r => { const n = new Set(r); if (!n.delete(id)) n.add(id); return n; }), []);
  return (
    <>
      <header>
        <h1>Inbox <small data-testid="count">{shown.length}</small></h1>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filter" aria-label="Filter" />
        <button onClick={() => setRead(r => (r.size ? new Set() : new Set(ALL.map(m => m.id))))}>{read.size ? 'Mark unread' : 'Mark all read'}</button>
      </header>
      {shown.map(m => <Row key={m.id} m={m} read={read.has(m.id)} onRead={onRead} />)}
    </>
  );
}

/** 100,000 lines, windowed by TanStack Virtual inside a box that scrolls. */
function Log() {
  const box = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({ count: 100_000, getScrollElement: () => box.current, estimateSize: () => 34, overscan: 8 });
  return (
    <>
      <header><h1>Log</h1><button onClick={() => v.scrollToIndex(50_000, { align: 'start' })}>Go to 50,000</button></header>
      <div ref={box} className="box" data-testid="box">
        <div style={{ height: v.getTotalSize(), position: 'relative' }}>
          {v.getVirtualItems().map(i => <div key={i.key} className="line" style={{ transform: `translateY(${i.start}px)` }}><span>Line {i.index.toLocaleString('en-GB')}</span><span>{((i.index * 7919) % 1000) / 10} ms</span></div>)}
        </div>
      </div>
    </>
  );
}

export function App() { return new URLSearchParams(location.search).get('view') === 'log' ? <Log /> : <Inbox />; }
