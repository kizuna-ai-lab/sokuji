import type { Locator, Page } from '@playwright/test';
import type { FakeOpenAi } from './openai';
import { expect } from './test';

/** OpenAI's row in Accounts and keys, opened. */
export async function openKeyRow(page: Page) {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('button', { name: 'Accounts and keys' }).first().click();
  const row = page.getByRole('group', { name: 'OpenAI', exact: true });
  // Left open, it is open still.
  const toggle = row.getByRole('button', { name: /^(View|Hide)$/ });
  if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
  return row;
}

/** Has notes written of the nth record of History, one without notes yet; answers the key OpenAI was asked with. */
export async function writeNotes(page: Page, openai: FakeOpenAi, nth = 0): Promise<string> {
  const before = openai.requests.length;
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.locator('[data-record] .history-row__open').nth(nth).click();
  await page.getByRole('button', { name: 'Write notes' }).click();
  const heading = page.getByRole('region', { name: 'Notes' }).getByRole('heading', { name: 'Fake notes title' });
  // What is sent is explained the first time only.
  const explanation = page.getByRole('group', { name: 'Before notes are written' });
  await expect(explanation.or(heading).first()).toBeVisible({ timeout: 30_000 });
  if (await explanation.isVisible()) await explanation.getByRole('button', { name: 'Write notes' }).click();
  await expect(heading).toBeVisible({ timeout: 30_000 });
  const keys = new Set(openai.requests.slice(before).filter((r) => r.path === '/chat/completions').map((r) => r.key));
  expect(keys.size).toBe(1);
  return [...keys][0];
}

/**
 * Puts a real key, a password or an account's address into `field`. Never `fill` or the keyboard: Playwright names
 * those steps by their value (`Fill "..."`), and the HTML report keeps the names whatever the spec says of traces and
 * pictures. This step's name says nothing of it. A trace would still hold the value, so the spec also turns that off.
 */
export async function enterSecret(field: Locator, secret: string): Promise<void> {
  await expect(field).toBeEditable({ timeout: 30_000 });
  await field.evaluate((el, value) => {
    if (!(el instanceof HTMLInputElement)) throw new Error('This is no text field.');
    el.focus();
    // Past React's own setter, or the change would not be seen.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, secret);
}
