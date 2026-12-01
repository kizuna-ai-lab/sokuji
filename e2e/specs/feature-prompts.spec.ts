import { baseStorage, mainAction } from '../support/app';
import { expect, test } from '../support/test';
import { addTranscriptionKey, fakeTranscription, transcriptionLineUp } from '../support/transcription';

// An upgraded user (a setup record, no prompt keys) meets the card once; a session afterwards brings no other prompt,
// and a session of a minute or more ends with the saved row.
test('the card once, then only the saved row', async ({ launchApp }) => {
  test.setTimeout(240_000);
  const sokuji = await launchApp({ seed: { storage: baseStorage('fake', { prompts: 'new' }) } });
  const { page, userData } = sokuji;
  const card = page.getByRole('dialog', { name: 'Try these features' });
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Got it' }).click();
  await expect(card).toHaveCount(0);
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await expect(mainAction(page)).toHaveText(/End Session/, { timeout: 30_000 });
  await page.waitForTimeout(62_000);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  // With or without a recording kept, the row says what the record holds.
  await expect(page.getByText(/Saved to History: you can (play it back, )?view the transcript and write notes\./)).toBeVisible({ timeout: 15_000 });
  await expect(card).toHaveCount(0);
  await expect(page.locator('.prompt-hint')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'History', exact: true })).toBeVisible(); // no dot: its name would carry the reason
  await page.getByRole('button', { name: 'Open this record' }).click();
  await expect(page.locator('.record-page')).toBeVisible();
  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
  const again = await launchApp({ userData });
  await expect(mainAction(again.page)).toBeEnabled({ timeout: 30_000 });
  await again.page.waitForTimeout(3_000);
  await expect(again.page.getByRole('dialog', { name: 'Try these features' })).toHaveCount(0);
  await again.close();
});

// "Import a file" opens the file chooser after a fast local check, for a user whose line-up can import: from History's
// own button, and from the card, which opens History first.
test('Import a file opens the file chooser for a user who can import, from History and from the card', async ({ launchApp }) => {
  const sokuji = await launchApp({
    fakeServices: true,
    seed: { storage: { ...baseStorage('soniox'), 'settings.lineup': JSON.stringify(transcriptionLineUp) } },
  });
  const { page } = sokuji;
  await fakeTranscription(sokuji);
  await addTranscriptionKey(sokuji);

  await page.getByRole('button', { name: 'History', exact: true }).click();
  const [fromHistory] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15_000 }),
    page.getByRole('button', { name: 'Import a file' }).click(),
  ]);
  expect(fromHistory.isMultiple()).toBe(false);
  await expect(page.getByRole('dialog', { name: 'Import a file' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to the session' }).click();

  // The card, reopened from Settings → General.
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^General/ }).click();
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  const card = page.getByRole('dialog', { name: 'Try these features' });
  await expect(card).toBeVisible({ timeout: 15_000 });
  const [fromCard] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15_000 }),
    card.getByRole('button', { name: 'Import a file' }).click(),
  ]);
  expect(fromCard.isMultiple()).toBe(false);
  await expect(page.getByTestId('history-list')).toBeVisible();
  expect(sokuji.errors).toEqual([]);
});

// For a user who cannot import, the button says why (and what to do) instead of opening a chooser that would fail.
test('Import a file explains what import needs, with no file chooser, for a user who cannot import', async ({ launchApp }) => {
  const sokuji = await launchApp({ seed: { storage: baseStorage('fake') } });
  const { page } = sokuji;
  let chooser = false;
  page.on('filechooser', () => { chooser = true; });
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Import a file' }).click();
  await expect(page.getByRole('dialog', { name: 'Import a file' })).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_000);
  expect(chooser).toBe(false);
  expect(sokuji.errors).toEqual([]);
});
