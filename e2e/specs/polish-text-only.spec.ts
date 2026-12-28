import { baseStorage, mainAction } from '../support/app';
import { readHistory } from '../support/history';
import { fakeOpenAi, lastUserText } from '../support/openai';
import { expect, test } from '../support/test';

// Polish is the step after translation, spoken or not. The fake transcriber hears, the fake translator translates
// (`[ja] …`) and the test's fake OpenAI polishes, with my translation not spoken. Nothing leaves the machine.
test('with my translation not spoken, each one is still polished: on the settings card, in the conversation and in the record', async ({ launchApp }) => {
  const sokuji = await launchApp({
    seed: {
      storage: {
        ...baseStorage('fake_transcriber'),
        'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: 'fake_transcriber', translation: 'fake_translator', speech: 'fake_voice', summarisation: null } }),
        'settings.common.sourceLanguage': 'en',
        'settings.common.targetLanguage': 'ja',
        'settings.common.textOnly': 'true',
        'settings.common.keepReplayAudio': 'true',
        'settings.common.optimizeSpeechProvider': 'openai_text',
      },
    },
  });
  const { page, userData } = sokuji;
  const openai = await fakeOpenAi(sokuji);
  openai.answerChat((request) => ({ text: `磨: ${/<translation>([\s\S]*)<\/translation>/.exec(lastUserText(request))?.[1] ?? ''}` }));
  // Not a key of any service. Loaded with the fake in place, so nothing is ever asked of OpenAI.
  await page.evaluate(() => localStorage.setItem('settings.openai.apiKey', 'sk-e2e-not-a-real-key'));
  await page.reload();
  await page.waitForLoadState('domcontentloaded');

  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^Session and audio/ }).click();
  const card = page.locator('#lineup-optimize-section');
  await expect(card.getByRole('combobox', { name: 'Polish', exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(card.getByText(/are sent to OpenAI Text Model \(gpt-5\.4-mini\) to polish each sentence\./)).toBeVisible({ timeout: 30_000 });
  await expect(card.getByText(/makes speech start a little later/)).toHaveCount(0);
  await page.keyboard.press('Escape');

  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await expect(page.getByText(/磨: \[ja\] I am fine, thank you\./).first()).toBeVisible({ timeout: 30_000 });
  // Nothing is read aloud.
  await expect(page.getByRole('button', { name: "Play this item's audio", disabled: false })).toHaveCount(0);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await sokuji.close();

  const [record] = readHistory(userData);
  const kept = record.segments.filter((s) => s.side === 'translation' && s.text.includes('I am fine'));
  expect(kept.length).toBeGreaterThanOrEqual(1);
  for (const s of kept) {
    expect(s.text).toMatch(/^\s*磨: \[ja\]/);
    expect(s.polishedFrom).toContain('[ja] I am fine, thank you.');
  }
  expect(openai.failures).toEqual([]);
  expect(sokuji.errors).toEqual([]);
});
