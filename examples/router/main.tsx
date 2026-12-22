import { createRoot } from 'react-dom/client';
import { createHashRouter, RouterProvider } from 'react-router';
import './styles.css';
import { Album, Home, Layout, NotFound, Photo } from './pages';

const router = createHashRouter([
  { path: '/', element: <Layout />, children: [
    { index: true, element: <Home /> },
    { path: 'albums/:album', element: <Album />, children: [{ path: ':photo', element: <Photo /> }] },
    { path: 'about', lazy: async () => ({ Component: (await import('./About')).default }) },
    { path: '*', element: <NotFound /> },
  ] },
]);

createRoot(document.getElementById('root')!).render(<RouterProvider router={router} />);
