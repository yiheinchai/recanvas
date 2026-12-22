import type { Plugin } from 'vite';
import type { RecanvasOptions } from './runtime/config';
export interface RecanvasPluginOptions extends Pick<RecanvasOptions, 'urlParam' | 'storageKey' | 'fontTimeout' | 'accessibility' | 'testHooks'> {
    /** As in `configure`: `'auto'` (default), `'canvas'` or `'dom'`. */
    renderer?: 'auto' | 'canvas' | 'dom';
    /** As in `configure`; a string is the URL of the worker script. */
    worker?: boolean | string;
    /** Put react-dom into the app's own bundle, as it is without recanvas, instead of a chunk loaded on demand (default
     * false). DOM mode then starts exactly as it would without recanvas; canvas mode downloads react-dom too. */
    bundleReactDom?: boolean;
    /** Have the built page fetch the renderer it is going to use along with its own script (default true). */
    preload?: boolean;
}
export default function recanvas(options?: RecanvasPluginOptions): Plugin;
