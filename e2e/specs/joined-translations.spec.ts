import { baseStorage, mainAction } from '../support/app';
import { expect, test } from '../support/test';

// A source said in one go and translated sentence by sentence (Local Native's live text) reads as one paragraph: its
// translations are one line under it, not one line each (owner, 2026-12-24). The fake service's `sentences` script:
// one English source of three sentences and their three Japanese translations, then an exchange of one sentence.
test('a source translated sentence by sentence draws its translations as one line, with one replay for them all', async ({ launchApp }) => {
  const sokuji = await launchApp({
    seed: {
      storage: {
        ...baseStorage('fake'),
        'settings.common.sourceLanguage': 'en',
        'settings.common.targetLanguage': 'ja',
        'settings.fake.script': 'sentences',
        // What is read aloud is kept for replay, so the line has a replay button.
        'settings.common.keepReplayAudio': 'true',
      },
    },
  });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();

  const translations = page.locator('.conversation-list .row-text.tr');
  await expect(translations.first()).toHaveText('この部屋で暮らすつもりなの？早く片付けなさい。部活が廃部になると聞いた時、胸が締め付けられた。', { timeout: 30_000 });
  await expect(page.locator('.conversation-list .row-text.src').first())
    .toHaveText('Are you planning to live in this room? Tidy it up quickly. When I heard the club would be disbanded, my chest tightened.');
  await expect(translations.nth(1)).toHaveText('ありがとう。', { timeout: 30_000 });
  await expect(translations).toHaveCount(2);
  // One replay per line: the joined line's plays its three sentences.
  const replay = page.getByRole('button', { name: "Play this item's audio" });
  await expect(replay).toHaveCount(2, { timeout: 30_000 });
  await expect(replay.first()).toBeEnabled({ timeout: 30_000 });

  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await sokuji.close();
});
