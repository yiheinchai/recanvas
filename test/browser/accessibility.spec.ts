// What the browser tells assistive technology about a page, from react-dom and from recanvas's accessibility copy.
// (This is the browser's accessibility tree, not a test with screen readers.)
import type { Page } from '@playwright/test';
import { test, expect, EXAMPLES, FEATURES } from './fixtures';

async function open(page: Page, name: string, renderer: string) {
  await page.goto(`${EXAMPLES}/${name}/?renderer=${renderer}`);
  await expect(page.getByRole('heading').first()).toBeAttached();
}
/** The tree without what the README says is missing: pictures with no name, and text made by CSS. */
const plain = (s: string) => s.split('\n').filter(l => !/^\s*- img$/.test(l)).join('\n')
  .replace(/^(\s*- img "[^"]*"):.*$/gm, '$1').replace(/ [+–]"/g, '"').replace('” — A', '” A')
  .replace(/^(\s*- [^\n:]*):\n\s*- text: (.*)$(?!\n\s*- text)/gm, '$1: $2').replace(/^(\s*- button "[^"]*"):$/gm, '$1');

test.describe('the accessibility tree', () => {
  for (const name of ['plain-css', 'css-modules', 'tailwind', 'router', 'forms', 'modals', 'headless']) test(`${name} reads the same`, async ({ browser }) => {
    const seen: string[] = [];
    for (const renderer of ['dom', 'canvas']) {
      const page = await browser.newPage();
      await open(page, name, renderer);
      if (renderer === 'dom') seen.push(plain(await page.locator('html').ariaSnapshot()));
      else await expect.poll(async () => plain(await page.locator('html').ariaSnapshot())).toBe(seen[0]);
      await page.close();
    }
  });
});

test.describe('assistive technology', () => {
  // (assistive technology presses, focuses and sets values without a pointer: so do these)
  const press = (page: Page, role: Parameters<Page['getByRole']>[0], name: string | RegExp) => page.getByRole(role, { name }).evaluate((e: HTMLElement) => e.click());

  test('presses a button, and hears what changed', async ({ browser }) => {
    const page = await browser.newPage();
    await open(page, 'plain-css', 'canvas');
    await expect(page.getByRole('button', { name: 'Can I take it on a plane?' })).not.toHaveAttribute('aria-expanded', 'true');
    await press(page, 'button', 'Can I take it on a plane?');
    await expect(page.getByRole('button', { name: 'Can I take it on a plane?' })).toHaveAttribute('aria-expanded', 'true');
    await page.close();
  });
  test('follows a link', async ({ browser }) => {
    const page = await browser.newPage();
    await open(page, 'router', 'canvas');
    await press(page, 'link', /Shapes/);
    await expect(page.getByRole('heading', { name: 'Shapes' })).toBeAttached();
    await page.close();
  });
  test('has only the open dialog to read', async ({ browser }) => {
    const page = await browser.newPage();
    await open(page, 'modals', 'canvas');
    const first = page.getByRole('button').first(), name = (await first.textContent())!.trim();
    await first.evaluate((e: HTMLElement) => e.click());
    await expect(page.getByRole('dialog')).toBeAttached();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).not.toBeAttached();
    await expect(page.getByRole('button', { name })).toBeAttached();
    await page.close();
  });
  test('is told about the focus', async ({ browser }) => {
    const page = await browser.newPage();
    await open(page, 'plain-css', 'canvas');
    const focus = () => page.evaluate(() => document.querySelector('recanvas-view')!.shadowRoot!.activeElement?.textContent?.trim() ?? '');
    await page.keyboard.press('Tab');
    await expect.poll(focus).not.toBe('');
    const was = await focus();
    await page.keyboard.press('Tab');
    await expect.poll(focus).not.toBe(was);
    // and can move it
    const b = page.getByRole('button', { name: 'What is in the box?' });
    await b.evaluate((e: HTMLElement) => e.focus());
    await expect.poll(() => page.evaluate(() => document.activeElement?.textContent)).toContain('What is in the box?');
    await page.close();
  });
  test('knows the field being typed in', async ({ browser }) => {
    const page = await browser.newPage();
    await open(page, 'forms', 'canvas');
    const field = page.getByRole('textbox', { name: 'Name' });
    await field.evaluate((e: HTMLElement) => e.focus());
    await expect(field).toBeFocused();
    await page.keyboard.type('Ada');
    await expect(field).toHaveValue('ADA');
    const tree = await page.locator('html').ariaSnapshot();
    expect(tree.match(/textbox "Name"/g)).toHaveLength(1);
    await page.close();
  });
  test('never hears a password', async ({ browser }) => {
    const page = await browser.newPage();
    await page.goto(`${FEATURES}/features/?renderer=canvas`);
    const values = () => page.evaluate(() => Array.from(document.querySelector('recanvas-view')?.shadowRoot?.querySelectorAll('input') ?? [], i => `${i.type} ${i.value}`).filter(v => v.startsWith('password')));
    await expect.poll(values).toContain('password ••••••');
    const field = page.locator('input[type=password][value], input[type=password]').last();
    await field.evaluate((e: HTMLElement) => e.focus());
    await page.keyboard.type('x');
    expect(await page.evaluate(() => (document.querySelector('recanvas-view')!.shadowRoot!.activeElement as HTMLInputElement).type)).toBe('password');
    await page.close();
  });
});
