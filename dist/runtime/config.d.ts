export type Renderer = 'canvas' | 'dom';
export interface RecanvasOptions {
    /** `'auto'` (default) and `'canvas'` draw to canvas where the browser can and use the DOM otherwise; `'dom'` always uses
     * react-dom. A function is called once, when the first root is created. */
    renderer?: Renderer | 'auto' | (() => Renderer | 'auto' | null | undefined);
    /** Name of a URL parameter that picks the renderer (`?renderer=dom`). Off by default. */
    urlParam?: string;
    /** A localStorage key that remembers the renderer picked with `urlParam`, or set by the app. Off by default. */
    storageKey?: string;
    /** Draw in a worker (default true). A URL starts the worker from that file, for pages whose Content Security Policy does not
     * allow `blob:` workers. Where no worker can run, the page is drawn on the main thread. */
    worker?: boolean | string | URL;
    /** How long the first paint waits for web fonts, in ms (default 300). Later fonts redraw the text they are used in. */
    fontTimeout?: number;
    /** Keep a hidden copy of the page's semantics in the DOM for screen readers and other assistive technology
     * (default true). See "Accessibility" in the README. */
    accessibility?: boolean;
    /** Expose `window.__recanvas`, which the Playwright helpers and the performance harness use. Off by default. */
    testHooks?: boolean;
    /** The app's own `react-dom/client`. DOM mode then uses it at once instead of loading it on demand, so it starts exactly
     * as an app without recanvas does; canvas mode has it in the bundle as well. */
    reactDom?: Pick<typeof import('react-dom/client'), 'createRoot' | 'hydrateRoot'>;
    /** Told when the page falls back to the DOM although canvas was asked for. By default, a console warning. */
    onFallback?: (reason: string) => void;
}
export declare const options: RecanvasOptions;
/** The page's own script already settled on the DOM (see the Vite plugin), before any module ran: then nothing of the
 * browser's is touched, not even until the first root is created. */
export declare const domOnly: boolean;
/** Set options for the whole page. Call it before the first `createRoot`. */
export declare function configure(o: RecanvasOptions): void;
/** What the browser (or React) lacks for the canvas renderer, or null. */
export declare function missingFeature(): string | null;
/** Can this browser run the canvas renderer? */
export declare function supportsCanvas(): boolean;
/** The page's renderer. The first call settles it. */
export declare function chooseRenderer(): Renderer;
/** Canvas was chosen but turned out not to be possible. */
export declare function fellBack(reason: string): void;
/** The renderer in use, or null before the first root was created. */
export declare function currentRenderer(): Renderer | null;
