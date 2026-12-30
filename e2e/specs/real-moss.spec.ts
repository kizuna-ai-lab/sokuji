import type { Page } from '@playwright/test';
import { baseStorage, forgetSecrets, mainAction } from '../support/app';
import { readHistory } from '../support/history';
import { expect, test } from '../support/test';

// Tagged @real: it talks to MOSS, so it is left out of `npm run e2e` and run with `npm run e2e:real`. It needs a MOSS
// key (E2E_MOSS_KEY) and costs a few sentences of speech.
//
// The built page (file://, web security on) reaches MOSS only through the app's own scheme, which the unit tests and the
// development window do not exercise the same way: the key check, the speech and the voice list all go through it here.

const KEY = process.env.E2E_MOSS_KEY ?? '';

// The key is typed into the app: a trace or a screenshot would keep it.
test.use({ trace: 'off', screenshot: 'off' });

async function openSettings(page: Page, category: string): Promise<void> {
  await page.locator('[data-tour="settings-button"]').click();
  await page.locator(`[data-category="${category}"]`).first().click();
}

test('MOSS reads the translations of another service, and its voices are listed, searched and heard @real', async ({ launchApp }, testInfo) => {
  test.skip(KEY === '', 'E2E_MOSS_KEY is not set');
  test.setTimeout(150_000);
  const stages = { transcription: 'fake', translation: 'fake', speech: 'moss' };
  const sokuji = await launchApp({
    seed: {
      storage: {
        ...baseStorage('fake'),
        'settings.lineup': JSON.stringify({ version: 2, stages: { ...stages, summarisation: null } }),
        // What is read aloud is kept for replay, so a row shows whether it has audio.
        'settings.common.keepReplayAudio': 'true',
      },
    },
  });
  const { page, userData } = sokuji;
  try {
    // A key MOSS does not know is refused, and the right one is taken.
    await openSettings(page, 'accounts');
    const row = page.locator('#account-moss-section');
    await row.locator('.accounts-row__toggle').click();
    await row.locator('input').first().fill('sk-not-a-real-key-0000');
    await row.getByRole('button', { name: 'Validate' }).click();
    // MOSS's own words: a 403 without them would be the app's scheme refusing its own page.
    await expect(row).toContainText('HTTP 403: iam api key auth failed', { timeout: 20_000 });
    // Not `fill`: Playwright names that step, key and all, in its report.
    await row.locator('input').first().evaluate((el: HTMLInputElement, key) => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, key);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, KEY);
    await row.getByRole('button', { name: 'Validate' }).click();
    await expect(row).toContainText('Key saved', { timeout: 20_000 });
    await page.keyboard.press('Escape');

    await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
    await mainAction(page).click();
    // A row can be replayed only once MOSS's audio for it has arrived: the fake's own audio is not used here.
    const replay = page.getByRole('button', { name: "Play this item's audio" });
    await expect(replay).toHaveCount(2, { timeout: 30_000 });
    await expect(replay.nth(0)).toBeEnabled({ timeout: 30_000 });
    await expect(replay.nth(1)).toBeEnabled({ timeout: 30_000 });
    await mainAction(page).click();
    await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });

    // Its voices: the whole list for the language, searched by name, one of them heard.
    await openSettings(page, 'lineup');
    const card = page.locator('.lineup-stage', { has: page.locator('select[aria-label="Speech"]') }).last();
    const trigger = card.locator('.voice-picker__trigger').first();
    if (!await trigger.isVisible()) await card.getByText('MOSS options').first().click();
    await trigger.click();
    await expect(page.locator('.voice-pop__refresh:not([disabled])')).toBeVisible({ timeout: 40_000 });
    const search = page.locator('.voice-pop__search input');
    const times = await search.evaluate(async (el: HTMLInputElement) => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      const ms: number[] = [];
      for (const value of ['a', '', 'a', '']) {
        const from = performance.now();
        set.call(el, value);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        ms.push(Math.round(performance.now() - from));
      }
      return ms;
    });
    const count = await page.locator('.voice-pop__count-value').first().innerText();
    testInfo.annotations.push({ type: 'voices / ms to list again per keystroke', description: `${count} / ${times.join(', ')}` });
    expect(Number(/\d+/.exec(count)?.[0])).toBeGreaterThan(100);
    await page.locator('.voice-pop .voice-row__btn').nth(1).click();
    await expect(page.locator('.voice-row__btn.is-playing')).toHaveCount(1, { timeout: 20_000 });
    await sokuji.close();

    const stored = readHistory(userData);
    expect(stored).toHaveLength(1);
    expect((JSON.parse(stored[0].services) as { stages?: Record<string, string> }).stages).toEqual(stages);
    // The browser logs the refused key's answer, and nothing else goes wrong.
    expect(sokuji.errors).toEqual([expect.stringContaining('status of 403')]);
  } finally {
    // The app keeps the key in its settings: whatever happened, it does not stay on disk.
    await sokuji.kill();
    forgetSecrets(userData);
  }
});
