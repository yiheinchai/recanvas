// What apps and libraries use of react-dom and react-dom/client, in both renderers.
import { test as base, expect, FEATURES } from './fixtures';

const test = base.extend<{ log: () => Promise<string[]> }>({
  log: async ({ page, renderer }, use) => {
    await page.goto(`${FEATURES}/api/?renderer=${renderer}`);
    await expect(page.getByRole('heading', { name: 'First root' })).toBeVisible();
    await use(() => page.evaluate(() => (window as unknown as { log: string[] }).log));
  },
});

test('refs are measured in layout effects', async ({ page, log }) => {
  await log();
  await expect(page.getByTestId('size')).toHaveText('210.5x40');
  await expect(page.getByTestId('version')).toHaveText('same');
});
test('flushSync has rendered when it returns', async ({ page, log }) => {
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  expect(await log()).toEqual(['after flushSync 1', 'document click on button']);
});
test('a portal into the body keeps context and events', async ({ page, log }) => {
  await page.getByRole('button', { name: 'Tip' }).click();
  await expect(page.getByTestId('tip')).toHaveText('Portal in dark');
  await page.getByTestId('tip').click();
  expect(await log()).toContain('tip');
  await page.getByRole('button', { name: 'Tip' }).click();
  await expect(page.getByTestId('tip')).toHaveCount(0);
});
test('transitions and Suspense', async ({ page, log }) => {
  await log();
  await expect(page.getByTestId('later')).toHaveText('loaded');
  await page.getByRole('button', { name: 'Add ten' }).click();
  await expect(page.getByTestId('count')).toHaveText('10');
});
test('form actions, useFormStatus and useActionState', async ({ page, log }) => {
  await log();
  await page.getByLabel('Note').fill('from the form');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Saving' })).toBeVisible();
  await expect(page.getByTestId('saved')).toHaveText('from the form');
  // (React resets the form after its action)
  await expect(page.getByLabel('Note')).toHaveValue('hello');
});
test('several roots render and unmount on their own', async ({ page, log }) => {
  await expect(page.getByRole('heading', { name: 'Second root' })).toBeVisible();
  await page.evaluate(() => (window as unknown as { rerender(): void }).rerender());
  await expect(page.getByRole('heading', { name: 'Rendered again' })).toBeVisible();
  await page.evaluate(() => (window as unknown as { two: { unmount(): void } }).two.unmount());
  await expect(page.getByRole('heading', { name: 'Rendered again' })).toHaveCount(0);
  expect(await log()).toContain('second root unmounted');
  await expect(page.getByRole('heading', { name: 'First root' })).toBeVisible();
});
test('elements a library makes itself are put before one another', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(() => {
    const at = document.querySelector('h1, h2')!.parentElement!, made = (t: string) => { const e = document.createElement('p'); e.textContent = t; return e; };
    const last = made('last'), first = made('first'), middle = made('middle');
    at.appendChild(last); at.insertBefore(first, last); first.after(middle);
    const tops = [first, middle, last].map(e => e.getBoundingClientRect().top);
    const r = { sorted: tops[0] < tops[1] && tops[1] < tops[2], inside: at.contains(middle), order: !!(first.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING) };
    at.removeChild(middle); last.remove(); first.remove();
    return { ...r, gone: !at.contains(middle) && !document.body.contains(last) };
  });
  expect(got).toEqual({ sorted: true, inside: true, order: true, gone: true });
});
test('the rows and cells of a table', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(() => {
    const at = document.querySelector('h1, h2')!.parentElement!;
    at.insertAdjacentHTML('beforeend', '<table id="t"><caption>c</caption><thead><tr><th>h</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr><tr><td>3</td></tr></tbody></table>');
    const t = document.getElementById('t') as HTMLTableElement;
    const r = t.insertRow(); r.insertCell().textContent = 'new'; r.insertCell(0).textContent = 'first';
    const out = [[...t.rows].map(r => [...r.cells].map(c => c.textContent)), t.rows.length, t.rows[2].rowIndex, t.rows[2].sectionRowIndex, t.rows[1].cells[1].cellIndex, t.tBodies.length, t.tHead?.rows.length, t.tFoot, t.caption?.textContent, t.tBodies[0].rows.item(0)?.cells.length];
    t.deleteRow(1); out.push(t.rows.length);
    t.remove();
    return JSON.stringify(out);
  });
  expect(got).toBe(JSON.stringify([[['h'], ['1', '2'], ['3'], ['first', 'new']], 4, 2, 1, 1, 1, 1, null, 'c', 2, 3]));
});
