// Frames and films among drawn content: what canvas cannot draw is shown by real elements.
import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const inside = `<body style="margin:0;background:#d8ecff;font:16px sans-serif"><button onclick="parent.postMessage('pressed','*');this.textContent='Pressed'" style="margin:20px;width:120px;height:40px">Press</button></body>`;
const poster = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#264653"/><circle cx="160" cy="90" r="50" fill="#e9c46a"/></svg>')}`;
const tall = `<body style="margin:0"><div style="height:200px;background:#ffd166"></div><div style="height:200px;background:#06d6a0"></div></body>`;

function App() {
  const [said, setSaid] = useState('nothing yet');
  const [open, setOpen] = useState(false);
  const [film, setFilm] = useState(true);
  const [failed, setFailed] = useState('');
  const frame = useRef<HTMLIFrameElement>(null), clip = useRef<HTMLVideoElement>(null);
  return <>
    <header><h1>Embeds</h1><button onClick={() => setOpen(true)}>Open</button><button onClick={() => setFilm(f => !f)}>Film</button></header>
    <main>
      <p id="said">{said}</p>
      <iframe ref={frame} title="A small page" srcDoc={inside} width={300} height={120} onLoad={() => setSaid(`loaded ${typeof frame.current?.contentWindow?.postMessage}`)} />
      <p>Between the two</p>
      {film && <video ref={clip} poster={poster} width={320} height={180} muted playsInline src="/missing.mp4" onError={() => setFailed(`failed, paused ${clip.current?.paused}, muted ${clip.current?.muted}`)} />}
      <p id="failed">{failed}</p>
      <div className="round"><iframe title="In a rounded card" srcDoc={tall} /></div>
      <div className="scroller"><div className="space" /><iframe title="In a scroller" srcDoc={tall} /><div className="space" /></div>
      <div className="end" />
    </main>
    {open && <div className="backdrop" onClick={() => setOpen(false)}><div className="dialog"><p>Above the frame</p><button onClick={() => { setSaid('closed'); }}>Close</button></div></div>}
  </>;
}
createRoot(document.getElementById('root')!).render(<App />);
