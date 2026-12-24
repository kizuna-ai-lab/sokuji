import type { Locator, Page } from '@playwright/test';
import { baseStorage, newUserData } from '../support/app';
import { openKeyRow, writeNotes } from '../support/keys';
import { fakeOpenAi } from '../support/openai';
import { meeting, seedHistory } from '../support/seed';
import { expect, test } from '../support/test';

// Several keys for one service, one per session preset (spec 2026-12-24): what each preset's requests carry, across a
// restart, and after one of the keys is removed. OpenAI is the test's fake.

const FREE = 'sk-e2e-free-key-0000-aaaa';
const PAID = 'sk-e2e-paid-key-0000-bbbb';
const FREE_MASK = 'sk-e…aaaa';
const PAID_MASK = 'sk-e…bbbb';

const control = (page: Page) => page.locator('.session-presets__button');
async function savePreset(page: Page, name: string) {
  await page.getByRole('textbox', { name: 'Name' }).fill(name);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(control(page)).toContainText(name);
}
async function switchTo(page: Page, name: string) {
  await control(page).click();
  await page.getByRole('menuitemradio', { name }).click();
  await expect(control(page)).toContainText(name);
}
const line = (row: Locator, mask: string) => row.locator('.key-list__key').filter({ hasText: mask });
const state = (row: Locator) => row.locator('.accounts-row__state');

test('each preset asks with its own key, after a restart too; the one whose key is removed needs a key, the other goes on', async ({ launchApp }) => {
  const userData = newUserData();
  seedHistory(userData, [1, 2, 3].map((n) => ({ id: `e2e-000${n}-aaaa`, startedAt: Date.now() - n * 3_600_000, durationMs: 180_000, sentences: meeting(18) })));
  const first = await launchApp({ userData, seed: { storage: { ...baseStorage('fake'), 'settings.openai.apiKey': FREE } } });
  const { page } = first;
  const openai = await fakeOpenAi(first);

  let row = await openKeyRow(page);
  await control(page).click();
  await savePreset(page, 'Free');
  await control(page).click();
  await page.getByRole('menuitem', { name: 'New preset…' }).click();
  await savePreset(page, 'Paid meetings');

  // Another key: used by the current preset alone.
  const field = row.locator('.key-list__another input[type="password"]');
  await field.fill(PAID);
  await field.press('Enter');
  await expect(row.getByRole('radio', { name: PAID_MASK })).toBeChecked();
  await expect(field).toHaveValue('');
  await expect(line(row, FREE_MASK)).toContainText('Free');
  await expect(line(row, FREE_MASK)).not.toContainText('Paid meetings');
  await expect(line(row, PAID_MASK)).toContainText('Paid meetings');
  await expect(state(row)).toContainText(PAID_MASK);

  expect(await writeNotes(page, openai, 0)).toBe(PAID);
  row = await openKeyRow(page);
  await switchTo(page, 'Free');
  await expect(row.getByRole('radio', { name: FREE_MASK })).toBeChecked();
  expect(await writeNotes(page, openai, 1)).toBe(FREE);
  expect(first.errors).toEqual([]);
  await first.close();

  const second = await launchApp({ userData });
  const again = await fakeOpenAi(second);
  row = await openKeyRow(second.page);
  await expect(control(second.page)).toContainText('Free');
  await expect(state(row)).toContainText(FREE_MASK);
  await switchTo(second.page, 'Paid meetings');
  await expect(state(row)).toContainText(PAID_MASK);

  await line(row, PAID_MASK).getByRole('button', { name: /^Remove/ }).click();
  const question = row.getByRole('alertdialog');
  await expect(question).toContainText('Paid meetings');
  await question.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(state(row)).toContainText('Needs a key');
  await expect(row.getByRole('radio', { name: FREE_MASK })).not.toBeChecked();
  await switchTo(second.page, 'Free');
  await expect(state(row)).toContainText(FREE_MASK);
  expect(await writeNotes(second.page, again, 2)).toBe(FREE);
  await openKeyRow(second.page);
  await switchTo(second.page, 'Paid meetings');
  await expect(state(row)).toContainText('Needs a key');
  expect(second.errors).toEqual([]);
});
