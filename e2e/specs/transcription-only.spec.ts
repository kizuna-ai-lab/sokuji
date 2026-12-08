import type { Page } from '@playwright/test';
import { baseStorage, mainAction } from '../support/app';
import { expect, test } from '../support/test';

// Transcription only is Translate switched off (owner, 2026-12-08): the session only transcribes. The fake
// transcriber can do that alone; the translator and the voice stay chosen, and are not run.
const seedOf = (extra: Record<string, string> = {}) => ({
  storage: {
    ...baseStorage('fake_transcriber'),
    'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: 'fake_transcriber', translation: 'fake_translator', speech: 'fake_voice', summarisation: null } }),
    'settings.common.sourceLanguage': 'en',
    'settings.common.targetLanguage': 'ja',
    ...extra,
  },
});

/** Opens Session and audio and switches Translate off, whether the page draws the line-up or lists its switches. */
async function turnTranslateOff(page: Page): Promise<void> {
  await expect(page.locator('[data-tour="settings-button"]')).toBeVisible({ timeout: 30_000 });
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^Session and audio/ }).click();
  const translate = page.getByRole('switch', { name: 'Translate', exact: true });
  await expect(translate).toBeChecked();
  await translate.click();
  await expect(translate).not.toBeChecked();
  await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem('settings.lineup') ?? 'null') as { stages: { transcriptionOnly?: boolean } } | null)?.stages.transcriptionOnly)).toBe(true);
  await page.keyboard.press('Escape');
}

const FACE_TO_FACE_NOTICE = 'Transcribe only is not available face to face. Turn Translate back on, or have the other side join from a meeting.';

test('with Translate off the session transcribes alone, and a leg set to translations still shows the original', async ({ launchApp }) => {
  const sokuji = await launchApp({
    seed: seedOf({ 'audio.mode': 'speaker', 'settings.common.speakerDisplayMode': 'translation' }),
  });
  const { page } = sokuji;
  await turnTranslateOff(page);

  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  // What the transcriber heard is shown although the leg is set to translations; nothing is translated.
  await expect(page.getByText('Hello. How are you today?').first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('I am fine, thank you.', { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/\[ja\]/)).toHaveCount(0);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
});

test('face to face with transcription only is refused, and the notice says why', async ({ launchApp }) => {
  // Translate is off and the other side is beside me. The fake transcriber does not run face to face, so
  // "beside me" is offered only as a refused choice, and the line-up asks to transcribe alone. (The Translate switch
  // is greyed once face to face is asked, so this is what the user is left with after asking it with Translate off.)
  const sokuji = await launchApp({
    seed: seedOf({
      'audio.mode': 'both',
      'audio.otherSide': 'beside',
      'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: 'fake_transcriber', translation: 'fake_translator', speech: 'fake_voice', summarisation: null, transcriptionOnly: true } }),
    }),
  });
  const { page } = sokuji;
  // The start gate refuses this shape: Start is not offered, and the panel says why.
  await expect(mainAction(page)).toBeDisabled({ timeout: 30_000 });
  await expect(page.getByText(FACE_TO_FACE_NOTICE).first()).toBeVisible({ timeout: 30_000 });
  // The choice stays on show, so the user can put the other side back in a meeting.
  await page.locator('[data-tour="mode-picker"]').getByRole('button', { name: /^Both/ }).click();
  await expect(page.getByRole('radio', { name: /Beside me/ })).toBeChecked();
  await page.keyboard.press('Escape');
  await sokuji.close();
});
