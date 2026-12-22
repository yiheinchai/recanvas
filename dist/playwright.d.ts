import type { Page, Locator, BrowserContext } from '@playwright/test';
export declare function wrapLocator(page: Page, real: Locator): Locator;
/** A Page whose locators resolve against the canvas renderer. Everything else is the real Page. */
export declare function wrapPage(page: Page): Page;
/** Prepare a page for a site drawn by recanvas and return it with locators that work there. Call it before `goto`. */
export declare function canvasPage(page: Page, browserName: string): Promise<Page>;
/** Pages opened later in this context (a second tab) are prepared too. */
export declare function canvasContext(context: BrowserContext, browserName: string): BrowserContext;
