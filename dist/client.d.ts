import type { ReactNode } from 'react';
import type { Root, RootOptions, HydrationOptions, Container } from 'react-dom/client';
export type { Root, RootOptions, HydrationOptions, Container };
export { configure, supportsCanvas, currentRenderer, type RecanvasOptions, type Renderer } from './runtime/config';
export declare const version: string;
/** Load the renderer this page will use ahead of `createRoot` (optional). */
export declare function preload(): void;
/** As react-dom's `createRoot`. */
export declare function createRoot(container: Element | DocumentFragment, options?: RootOptions): Root;
/** As react-dom's `hydrateRoot`. In canvas mode there is nothing to hydrate: the server's HTML stays on screen until the
 * first canvas frame replaces it. */
export declare function hydrateRoot(container: Element | Document, children: ReactNode, options?: HydrationOptions): Root;
declare const _default: {
    createRoot: typeof createRoot;
    hydrateRoot: typeof hydrateRoot;
    version: string;
};
export default _default;
