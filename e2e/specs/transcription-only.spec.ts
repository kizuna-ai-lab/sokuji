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
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  // The leg's button says what the run shows, the original; the stored display mode was never rewritten, so the leg
  // is still set to translations only.
  const meMode = page.getByRole('button', { name: /^Me: .* click to change$/ });
  const storedMode = () => page.evaluate(() => localStorage.getItem('settings.common.speakerDisplayMode'));
  await expect(meMode).toHaveAccessibleName(/^Me: Src /);
  await expect(meMode).toHaveAttribute('data-mode', 'source');
  expect(await storedMode()).toBe('translation');
  // Show both lines: the button cycles through the modes, so it is pressed until it says it shows both, whatever
  // the order of the cycle. No translation row exists, so the translator did not run.
  // Each press waits for the mode to change, so the next read is of the new mode and the loop cannot press past it.
  for (let i = 0; i < 4; i++) {
    const before = await meMode.getAttribute('data-mode');
    if (before === 'both') break;
    await meMode.click();
    await expect(meMode).not.toHaveAttribute('data-mode', before!);
  }
  await expect(meMode).toHaveAttribute('data-mode', 'both');
  await expect(meMode).toHaveAccessibleName(/^Me: Both /);
  // A press moves on from what the button showed, and is stored.
  await expect.poll(storedMode).toBe('both');
  await expect(page.getByText('Hello. How are you today?').first()).toBeVisible();
  await expect(page.getByText(/\[ja\]/)).toHaveCount(0);
  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
});

test('face to face with transcription only is refused, and the notice says why', async ({ launchApp }) => {
  // The other side is already beside me, but the mode is Me: Translate can be switched off (it is greyed only in
  // Both). Face to face is then asked by moving to Both, and the start gate refuses it.
  const sokuji = await launchApp({ seed: seedOf({ 'audio.mode': 'speaker', 'audio.otherSide': 'beside' }) });
  const { page } = sokuji;
  await turnTranslateOff(page);

  await page.locator('[data-tour="mode-picker"]').getByRole('button', { name: /^Both/ }).click();
  // The notice first: Start is also disabled while the provider loads, so disabled alone proves nothing.
  await expect(page.getByText(FACE_TO_FACE_NOTICE).first()).toBeVisible({ timeout: 30_000 });
  await expect(mainAction(page)).toBeDisabled();
  // The choice stays on show, so the user can put the other side back in a meeting.
  await page.locator('[data-tour="mode-picker"]').getByRole('button', { name: /^Both/ }).click();
  await expect(page.getByRole('radio', { name: /Beside me/ })).toBeChecked();
  await page.keyboard.press('Escape');
  expect(sokuji.errors).toEqual([]);
  await sokuji.close();
});
