import fs from 'node:fs';
import { baseStorage, forgetSecrets, mainAction } from '../support/app';
import { catchUpFrames, type CatchUpFrame } from '../support/catchUp';
import { pcm16Mono, say } from '../support/speech';
import { expect, test } from '../support/test';

const KEY = process.env.E2E_SONIOX_KEY ?? '';
/** A continuous English recording (16-bit mono PCM WAV), a minute or two of it: what the run says into the microphone. */
const SOURCE = process.env.E2E_CATCHUP_SOURCE ?? '';
/** After the recording ends, how long the session runs on for the translations still to come out of the speech queue. */
const DRAIN_MS = 75_000;

// The key is typed into the app: a trace would keep it.
test.use({ trace: 'off' });

// Tagged @real: talks to Soniox itself (E2E_SONIOX_KEY), so it is left out of `npm run e2e` and run with
// `npm run e2e:real`. English to Japanese on a continuous source, through the fake microphone, once with playback
// catch-up on and once with it off; each run's `playback.catch_up.summary` frame and each ref's engine factor are
// recorded (attached to the report, and printed as JSON lines). What it asserts is only that catch-up ended nearer
// the speaker than leaving it off; the numbers are what the run is for.
for (const catchUp of [true, false]) {
  test(`@real Soniox en to ja on a continuous source, catch-up ${catchUp ? 'on' : 'off'}`, async ({ launchApp }, testInfo) => {
    test.skip(!KEY, 'E2E_SONIOX_KEY is not set');
    test.skip(!SOURCE, 'E2E_CATCHUP_SOURCE is not set');
    test.setTimeout(10 * 60_000);
    const clip = pcm16Mono(fs.readFileSync(SOURCE), 'E2E_CATCHUP_SOURCE');
    const sokuji = await launchApp({
      seed: {
        storage: {
          ...baseStorage('soniox'),
          'settings.common.sourceLanguage': 'en',
          'settings.common.targetLanguage': 'ja',
          'settings.common.diagnosticLogs': 'true',
          'settings.common.playbackCatchUp': String(catchUp),
          'e2e.mic': 'speech',
        },
      },
    });
    const { page, userData } = sokuji;
    try {
      // The key goes in the way a user puts it in: Settings, Accounts and keys, Soniox.
      await page.locator('[data-tour="settings-button"]').click();
      await page.getByRole('navigation').getByRole('button', { name: /^Accounts and keys/ }).click();
      await page.getByRole('group', { name: 'Soniox', exact: true }).getByRole('button', { name: 'Add key' }).click();
      await page.getByPlaceholder('Soniox API key').fill(KEY);
      await page.getByRole('button', { name: 'Save and find its region' }).click();
      await expect(page.locator('.soniox-key__line')).toContainText(/Key works · Belongs to /, { timeout: 60_000 });
      await page.keyboard.press('Escape');
      sokuji.errors.length = 0;

      await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
      await mainAction(page).click();
      await page.waitForTimeout(3_000); // the session connecting
      await say(page, clip);
      await page.waitForTimeout(DRAIN_MS);
      await mainAction(page).click();
      await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });

      const frames = await catchUpFrames(sokuji);
      const [summary] = frames.filter((f) => f.type === 'playback.catch_up.summary');
      const refs = frames.filter((f) => f.type === 'playback.catch_up');
      expect(summary, 'the run framed its summary').toBeDefined();
      expect(summary.data.enabled).toBe(catchUp);
      const engine = refs.map((f) => (f.data.engine === undefined ? null : Number(f.data.engine)));
      const result = { catchUp, summary: summary.data, engine, lag_s: refs.map((f) => (f.data.lag_s === undefined ? null : Number(f.data.lag_s))) };
      await testInfo.attach(`catch-up-${catchUp ? 'on' : 'off'}.json`, { body: JSON.stringify(result, null, 1), contentType: 'application/json' });
      console.log(`CATCHUP_RESULT ${JSON.stringify(result)}`);
      expect(frames.some((f: CatchUpFrame) => f.type === 'playback.catch_up.unavailable')).toBe(false);
      if (catchUp) {
        expect(Number(summary.data.rate_max)).toBeGreaterThan(1);
        // Soniox's streams opened faster: the engine factor reached the run's frames.
        expect(Number(summary.data.engine_rate_max ?? 1)).toBeGreaterThan(1);
      } else {
        expect(Number(summary.data.rate_max)).toBe(1);
        expect(summary.data.engine_rate_max).toBeUndefined();
      }
    } finally {
      // The app keeps the key in its settings: whatever happened, it does not stay on disk.
      await sokuji.kill();
      forgetSecrets(userData);
      fs.rmSync(`${userData}/Local Storage`, { recursive: true, force: true });
    }
  });
}
