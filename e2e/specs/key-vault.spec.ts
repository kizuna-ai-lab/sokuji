import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { baseStorage, newUserData, type Sokuji } from '../support/app';
import { fakeOpenAi, type FakeOpenAi } from '../support/openai';
import { meeting, seedHistory } from '../support/seed';
import { expect, test } from '../support/test';

// The saved keys (spec 2026-12-24): moved out of the page's plain storage into a file the system encrypts, and still
// the ones the services are asked with. OpenAI is the test's fake.

const OLD = 'sk-e2e-stored-before';
const NEW = 'sk-e2e-typed-later';

const plain = (page: Page) => page.evaluate(() => JSON.stringify({ ...localStorage }));
const file = (sokuji: Sokuji) => fs.readFileSync(path.join(sokuji.userData, 'secrets.bin')).toString('latin1');

async function openKey(page: Page) {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('button', { name: 'Accounts and keys' }).first().click();
  const row = page.getByRole('group', { name: 'OpenAI', exact: true });
  await row.getByRole('button', { name: 'View' }).click();
  return row;
}

/** The key the next notes request carries. */
async function writeNotes(page: Page, openai: FakeOpenAi): Promise<string> {
  const before = openai.requests.length;
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.locator('[data-record] .history-row__open').first().click();
  await page.getByRole('button', { name: 'Write notes' }).click();
  await page.getByRole('group', { name: 'Before notes are written' }).getByRole('button', { name: 'Write notes' }).click();
  await expect(page.getByRole('region', { name: 'Notes' }).getByRole('heading', { name: 'Fake notes title' })).toBeVisible({ timeout: 30_000 });
  return openai.requests[before].key;
}

test('a key stored by an older version moves into the encrypted file and keeps working; an edited one is there after a restart', async ({ launchApp }) => {
  const userData = newUserData();
  seedHistory(userData, [{ id: 'e2e-0001-aaaa', startedAt: Date.now() - 3_600_000, durationMs: 180_000, sentences: meeting(18) }]);
  const first = await launchApp({ userData, seed: { storage: { ...baseStorage('fake'), 'settings.openai.apiKey': OLD } } });
  const openai = await fakeOpenAi(first);
  await expect.poll(() => plain(first.page)).not.toContain(OLD);
  expect(file(first)).not.toContain(OLD);
  expect(await writeNotes(first.page, openai)).toBe(OLD);

  const row = await openKey(first.page);
  const field = row.locator('input[type="password"]').first();
  await expect(field).toHaveValue(OLD);
  const stored = file(first);
  await field.fill(NEW);
  await expect.poll(() => file(first)).not.toBe(stored);
  expect(await plain(first.page)).not.toContain(NEW);
  expect(file(first)).not.toContain(NEW);
  expect(first.errors).toEqual([]);
  await first.close();

  const second = await launchApp({ userData });
  await fakeOpenAi(second);
  await expect((await openKey(second.page)).locator('input[type="password"]').first()).toHaveValue(NEW);
});

test('a computer without a keyring is told that nothing protects the keys', async ({ launchApp }) => {
  test.skip(process.platform !== 'linux' || process.env.SOKUJI_E2E_KEYRING === '1', 'only a Linux without a keyring is');
  const { page } = await launchApp({ seed: { storage: { ...baseStorage('fake'), 'settings.openai.apiKey': OLD } } });
  await openKey(page);
  await expect(page.getByText('This computer has no keyring, so the keys saved here are not protected by the system.')).toBeVisible();
});

test('keys that cannot be read are said to be there, and a restart reads them again', async ({ launchApp }) => {
  const userData = newUserData();
  const first = await launchApp({ userData, seed: { storage: { ...baseStorage('fake'), 'settings.openai.apiKey': OLD } } });
  await expect.poll(() => plain(first.page)).not.toContain(OLD);
  await first.close();
  const secrets = path.join(userData, 'secrets.bin');
  const good = fs.readFileSync(secrets);
  fs.writeFileSync(secrets, 'not what the system wrote');

  const second = await launchApp({ userData });
  await second.page.locator('[data-tour="settings-button"]').click();
  await second.page.getByRole('button', { name: 'Accounts and keys' }).first().click();
  await expect(second.page.getByText("Your saved keys could not be read: the system's keychain is locked or refused. They are still there. The system is asked again when Sokuji restarts.")).toBeVisible();
  // Asked again in this run, the system would answer as it did: a restart is offered instead.
  await expect(second.page.getByRole('button', { name: 'Restart Sokuji' })).toBeVisible();
  await expect(second.page.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  const row = second.page.getByRole('group', { name: 'OpenAI', exact: true });
  await expect(row.getByText("Saved key can't be read now")).toBeVisible();
  expect(fs.readFileSync(secrets, 'utf8')).toBe('not what the system wrote');
  await second.close();

  fs.writeFileSync(secrets, good);
  const third = await launchApp({ userData });
  await third.page.locator('[data-tour="settings-button"]').click();
  await third.page.getByRole('button', { name: 'Accounts and keys' }).first().click();
  const again = third.page.getByRole('group', { name: 'OpenAI', exact: true });
  await again.getByRole('button', { name: 'View' }).click();
  await expect(again.locator('input[type="password"]').first()).toHaveValue(OLD);
});
