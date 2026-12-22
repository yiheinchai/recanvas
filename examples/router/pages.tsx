import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useNavigate, useParams, useSearchParams, ScrollRestoration } from 'react-router';
import { ALBUMS } from './albums';

export function Layout() {
  return (
    <>
      <header className="top">
        <Link to="/" className="brand">Contact sheet</Link>
        <nav>
          <NavLink to="/" end>Albums</NavLink>
          <NavLink to="/about">About</NavLink>
        </nav>
      </header>
      <main><Outlet /></main>
      <ScrollRestoration />
    </>
  );
}

export function Home() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const found = ALBUMS.filter(a => a.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <h1>Albums</h1>
      <input className="search" type="search" placeholder="Search albums" aria-label="Search albums" value={q} onChange={e => setParams(e.target.value ? { q: e.target.value } : {}, { replace: true })} />
      <ul className="albums">
        {found.map(a => (
          <li key={a.id}>
            <Link to={`/albums/${a.id}`}>
              <img src={a.photos[0].src} alt="" loading="lazy" />
              <strong>{a.title}</strong>
              <span>{a.photos.length} pictures</span>
            </Link>
          </li>
        ))}
      </ul>
      {!found.length && <p role="status">No album matches “{q}”.</p>}
    </>
  );
}

export function Album() {
  const { album } = useParams();
  const a = ALBUMS.find(x => x.id === album);
  if (!a) return <NotFound />;
  return (
    <>
      <p className="crumbs"><Link to="/">Albums</Link> / {a.title}</p>
      <h1>{a.title}</h1>
      <div className="grid">
        {a.photos.map(p => <Link key={p.id} to={`/albums/${a.id}/${p.id}`} preventScrollReset className="thumb"><img src={p.src} alt={p.alt} /></Link>)}
      </div>
      <Outlet />
    </>
  );
}

export function Photo() {
  const { album, photo } = useParams();
  const nav = useNavigate();
  const a = ALBUMS.find(x => x.id === album)!, i = a.photos.findIndex(p => p.id === photo), p = a.photos[i];
  const [size, setSize] = useState('');
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') nav(`/albums/${a.id}`);
      if (e.key === 'ArrowRight' && a.photos[i + 1]) nav(`/albums/${a.id}/${a.photos[i + 1].id}`, { replace: true });
      if (e.key === 'ArrowLeft' && i > 0) nav(`/albums/${a.id}/${a.photos[i - 1].id}`, { replace: true });
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [a, i, nav]);
  if (!p) return null;
  return (
    <div className="viewer" role="dialog" aria-label={p.alt} onClick={() => nav(`/albums/${a.id}`)}>
      <figure onClick={e => e.stopPropagation()}>
        <img key={p.id} src={p.src} alt={p.alt} onLoad={e => setSize(`${e.currentTarget.naturalWidth} × ${e.currentTarget.naturalHeight}`)} />
        <figcaption>{p.alt} <small>{size}</small></figcaption>
      </figure>
    </div>
  );
}

export function NotFound() { return <><h1>Not found</h1><p><Link to="/">Back to the albums</Link></p></>; }
