import { test, expect } from './fixtures';

test.beforeEach(({ open }) => open('forms'));

test('a controlled field changes what is typed', async ({ page }) => {
  const name = page.getByLabel('Name');
  await name.click();
  await page.keyboard.type('maria lopez');
  await expect(name).toHaveValue('MARIA LOPEZ');
});

test('the caret moves and selects by keyboard', async ({ page }) => {
  const field = page.getByLabel('Email'), notes = page.getByLabel('Notes');
  await field.click();
  await page.keyboard.type('sam@example');
  for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowLeft');
  await page.keyboard.type('uel');
  await expect(field).toHaveValue('samuel@example');
  await page.keyboard.press('Shift+Home');
  await page.keyboard.press('Backspace');
  await expect(field).toHaveValue('@example');
  await notes.click();
  await page.keyboard.type('first line\nsecond');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.type('X');
  await expect(notes).toHaveValue('first lineX\nsecond');
  expect(await notes.evaluate(e => (e as HTMLTextAreaElement).selectionStart)).toBe(11);
});

test('a wrong value is reported when the field is left', async ({ page }) => {
  await page.getByLabel('Email').fill('nobody');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('alert')).toHaveText('Enter an email address.');
  await page.getByLabel('Email').fill('sam@example.com');
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('every kind of field reaches the submitted values', async ({ page }) => {
  await page.getByLabel('Name').fill('Ana');
  await page.getByLabel('Email').fill('ana@example.com');
  await page.getByLabel('Room').selectOption('family');
  await page.getByLabel(/Nights/).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.getByLabel('Sea').check();
  await page.getByLabel('Breakfast').uncheck();
  await page.getByLabel('Notes').fill('Late arrival\nwith a dog');
  await expect(page.getByText('97 characters left')).toBeVisible();
  await page.getByRole('button', { name: 'Book' }).click();
  await expect(page.getByTestId('sent')).toBeVisible();
  expect(JSON.parse((await page.getByTestId('sent').textContent())!)).toEqual({ name: 'ANA', email: 'ana@example.com', nights: 4, room: 'family', breakfast: false, view: 'sea', notes: 'Late arrival\nwith a dog' });
});

test('Enter in a field submits, a radio group moves with the arrows', async ({ page }) => {
  await page.getByLabel('Garden').focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByLabel('Street')).toBeChecked();
  await page.getByLabel('Email').fill('a@b.co');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sent')).toContainText('"view": "street"');
});

test('the browser rules of a form, its data and its action', async ({ page }) => {
  const form = page.getByRole('form', { name: 'Feedback' });
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(form.getByRole('status')).toHaveCount(0);
  await expect(form.getByLabel('Who are you?')).toBeFocused();
  await form.getByLabel('Who are you?').fill('Kim');
  await form.getByLabel('Score').fill('5');
  await form.getByLabel('food').check();
  await form.getByLabel('beds').check();
  await expect(form.getByLabel(/pool/)).toBeDisabled();
  await form.getByRole('button', { name: 'Send' }).click();
  await expect(form.getByRole('button', { name: 'Sending…' })).toBeDisabled();
  await expect(form.getByRole('status')).toHaveText('Thanks, Kim. You gave 5 out of 5 for food and beds.');
});

test('reset puts the first values back', async ({ page }) => {
  const form = page.getByRole('form', { name: 'Feedback' });
  await form.getByLabel('Score').fill('1');
  await form.getByLabel('staff').check();
  await form.getByRole('button', { name: 'Reset' }).click();
  await expect(form.getByLabel('Score')).toHaveValue('4');
  await expect(form.getByLabel('staff')).not.toBeChecked();
});

test('Tab goes through the fields in order', async ({ page }) => {
  await page.getByLabel('Name').focus();
  const at = () => page.evaluate(() => { const a = document.activeElement as HTMLInputElement; return a.id || a.value || a.textContent; });
  const seen = [await at()];
  for (let i = 0; i < 5; i++) { await page.keyboard.press('Tab'); seen.push(await at()); }
  expect(seen).toEqual(['name', 'email', 'room', 'nights', 'garden', 'on']);
  await page.keyboard.press('Shift+Tab');
  expect(await at()).toBe('garden');
});

test('copy, cut, paste and undo in a field', async ({ page, browserName }) => {
  const notes = page.getByLabel('Notes');
  await notes.fill('one two');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('ControlOrMeta+X');
  await expect(notes).toHaveValue('');
  await page.keyboard.press('ControlOrMeta+V');
  await page.keyboard.press('ControlOrMeta+V');
  await expect(notes).toHaveValue('one twoone two');
  if (browserName === 'chromium') { await page.keyboard.press('ControlOrMeta+Z'); await expect(notes).toHaveValue('one two'); }
});
