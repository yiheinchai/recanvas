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
test('observers of size and of what is on screen', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(async () => {
    const at = document.querySelector('h1, h2')!.parentElement!, wait = () => new Promise(r => setTimeout(r, 120));
    at.insertAdjacentHTML('beforeend', '<div id="o" style="width:100px;height:20px"></div><div id="far" style="margin-top:3000px;height:10px"></div>');
    const o = document.getElementById('o')!, far = document.getElementById('far')!, sizes: number[] = [], seen: boolean[] = [];
    const ro = new ResizeObserver(l => sizes.push(l[0].contentRect.width)), io = new IntersectionObserver(l => seen.push(l[0].isIntersecting));
    ro.observe(o); io.observe(far); await wait();
    o.style.width = '60px'; far.scrollIntoView(); await wait();
    ro.disconnect(); io.disconnect(); o.style.width = '10px'; scrollTo(0, 0); await wait();
    o.remove(); far.remove();
    return JSON.stringify([sizes, seen]);
  });
  expect(got).toBe('[[100,60],[false,true]]');
});
test('units of the window', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(() => {
    const at = document.querySelector('h1, h2')!.parentElement!;
    at.insertAdjacentHTML('beforeend', '<div id="u"><i style="display:block;height:50dvh;width:25svw"></i><i style="display:block;height:10lvh;width:5vmin"></i></div>');
    const u = document.getElementById('u')!, r = Array.from(u.children, e => { const q = e.getBoundingClientRect(); return [q.width / innerWidth, q.height / innerHeight]; });
    u.remove();
    return r.flat().map(v => v.toFixed(3)).join(' ');
  });
  expect(got).toBe('0.250 0.500 0.036 0.100');
});
test('a field whose value comes back late keeps the order of what is typed', async ({ page, log }) => {
  await log();
  const field = page.getByRole('textbox', { name: 'Slow' });
  await field.pressSequentially('harbour', { delay: 90 });
  await expect(field).toHaveValue('harbour');
  await field.evaluate((e: HTMLInputElement) => { setTimeout(() => e.setSelectionRange(0, 4), 30); });
  await page.waitForTimeout(100);
  await page.keyboard.type('P');
  await expect(field).toHaveValue('Pour');
});
test('text found in the page is wrapped in an element, and unwrapped again', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(() => {
    const at = document.querySelector('h1, h2')!.parentElement!, box = document.createElement('div');
    box.innerHTML = '<p>The harbour <b>wall</b></p>'; at.append(box);
    const text = document.createTreeWalker(at.lastElementChild!, NodeFilter.SHOW_TEXT).nextNode()!, r = document.createRange();
    r.setStart(text, 4); r.setEnd(text, 11);
    const was = r.getBoundingClientRect(), mark = document.createElement('mark');
    r.surroundContents(mark);
    const p = mark.parentNode as HTMLElement, now = mark.getBoundingClientRect(), found = document.querySelectorAll('mark').length;
    const out = [mark.textContent, mark.isConnected, found, p.innerHTML, Math.abs(was.width - now.width) < 1 && Math.abs(was.left - now.left) < 1];
    p.replaceChild(document.createTextNode(mark.textContent), mark); p.normalize();
    out.push(p.innerHTML, p.childNodes.length, mark.isConnected);
    box.remove();
    return out;
  });
  expect(got).toEqual(['harbour', true, 1, 'The <mark>harbour</mark> <b>wall</b>', true, 'The harbour <b>wall</b>', 2, false]);
});
test('white space at the end of a line has a place, without a width', async ({ page, log }) => {
  await log();
  const got = await page.evaluate(() => {
    const at = document.querySelector('h1, h2')!.parentElement!, box = document.createElement('div');
    box.innerHTML = '<p>quay </p>'; at.append(box);
    const text = document.createTreeWalker(box, NodeFilter.SHOW_TEXT).nextNode()!, r = document.createRange();
    r.setStart(text, 0); r.setEnd(text, 4); const word = r.getBoundingClientRect();
    r.setStart(text, 4); r.setEnd(text, 5); const space = r.getBoundingClientRect();
    box.remove();
    return [space.width, Math.abs(space.left - word.right) < 1, space.top === word.top];
  });
  expect(got).toEqual([0, true, true]);
});
