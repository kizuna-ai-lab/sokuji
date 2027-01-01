import fs from 'node:fs';
import { DEFAULT_MAX_SPEED } from '../../src/lib/audio/speed/constants';
import { baseStorage, forgetSecrets, mainAction } from '../support/app';
import { enterSecret } from '../support/keys';
import { speedFrames, type SpeedFrame } from '../support/playbackSpeed';
import { pcm16Mono, say } from '../support/speech';
import { expect, test } from '../support/test';

const KEY = process.env.E2E_SONIOX_KEY ?? '';
/** A continuous English recording (16-bit mono PCM WAV), a minute or two of it: what the run says into the microphone. */
const SOURCE = process.env.E2E_SPEED_SOURCE ?? '';
/** After the recording ends, how long the session runs on for the translations still to come out of the speech queue. */
const DRAIN_MS = 75_000;
/** The auto run's maximum speed, as seeded. */
const AUTO_MAX = DEFAULT_MAX_SPEED;
/** The stretcher holds each block to the maximum ÷ engine; the frames give `cap_max` to four decimals, so half a unit of the last is added to the maximum. */
const capMaxReported = (max: number) => max + 0.00005;

// The key is typed into the app: a trace would keep it.
test.use({ trace: 'off' });

// Tagged @real: talks to Soniox itself (E2E_SONIOX_KEY), so it is left out of `npm run e2e` and run with
// `npm run e2e:real`. English to Japanese on a continuous source, through the fake microphone, once with auto
// speed and once at a fixed 1.0; each run's `playback.speed.summary` frame and each ref's engine factor are
// recorded (attached to the report, and printed as JSON lines). What it asserts: no frame says the stretch worker was
// unavailable; in auto the client stretched (rate_max > 1), the engine factor reached the run's frames, and
// for every ref that carried an engine factor, the largest per-clip engine x client rate (`cap_max`) stays within the seeded maximum; at a fixed 1.0 nothing was
// sped up. It does not compare lag between the two runs: they received different amounts of speech, so the numbers
// are what the run is for.
for (const auto of [true, false]) {
  test(`@real Soniox en to ja on a continuous source, ${auto ? 'auto speed' : 'fixed 1.0'}`, async ({ launchApp }, testInfo) => {
    test.skip(!KEY, 'E2E_SONIOX_KEY is not set');
    test.skip(!SOURCE, 'E2E_SPEED_SOURCE is not set');
    test.setTimeout(10 * 60_000);
    const clip = pcm16Mono(fs.readFileSync(SOURCE), 'E2E_SPEED_SOURCE');
    const sokuji = await launchApp({
      seed: {
        storage: {
          ...baseStorage('soniox'),
          'settings.common.sourceLanguage': 'en',
          'settings.common.targetLanguage': 'ja',
          'settings.common.diagnosticLogs': 'true',
          'settings.common.playbackSpeedMode': auto ? 'auto' : 'fixed',
          'settings.common.autoMaxSpeed': String(AUTO_MAX),
          'settings.common.fixedSpeed': '1',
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
      await enterSecret(page.getByPlaceholder('Soniox API key'), KEY);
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

      const frames = await speedFrames(sokuji, 'playback.speed.summary');
      const [summary] = frames.filter((f) => f.type === 'playback.speed.summary');
      const refs = frames.filter((f) => f.type === 'playback.speed');
      expect(summary, 'the run framed its summary').toBeDefined();
      expect(summary.data.speed_mode).toBe(auto ? 'auto' : 'fixed');
      // The cap the run held: the maximum it was seeded with, which auto's summary frame repeats.
      const max = auto ? Number(summary.data.speed_setting) : AUTO_MAX;
      if (auto) expect(max).toBe(AUTO_MAX);
      const engine = refs.map((f) => (f.data.engine === undefined ? null : Number(f.data.engine)));
      const rateMax = refs.map((f) => (f.data.rate_max === undefined ? null : Number(f.data.rate_max)));
      const capMax = refs.map((f) => (f.data.cap_max === undefined ? null : Number(f.data.cap_max)));
      const result = { auto, summary: summary.data, engine, rate_max: rateMax, cap_max: capMax, lag_s: refs.map((f) => (f.data.lag_s === undefined ? null : Number(f.data.lag_s))) };
      await testInfo.attach(`speed-${auto ? 'auto' : 'fixed'}.json`, { body: JSON.stringify(result, null, 1), contentType: 'application/json' });
      console.log(`SPEED_RESULT ${JSON.stringify(result)}`);
      expect(frames.some((f: SpeedFrame) => f.type === 'playback.speed.unavailable')).toBe(false);
      if (auto) {
        expect(Number(summary.data.rate_max)).toBeGreaterThan(1);
        // Soniox's streams opened faster: the engine factor reached the run's frames.
        expect(Number(summary.data.engine_rate_max ?? 1)).toBeGreaterThan(1);
        // The cap holds per ref. A ref's own engine x rate_max does not show it: the ref's first clips are made before the
        // factor is set and may run faster, so `cap_max` is taken per clip, over the clips that carried an engine factor.
        for (const [i, e] of engine.entries()) {
          // `engine` is framed to two decimals: a factor a hair over 1 shows as 1, yet its clips carry `cap_max`. Every one reported is checked.
          if (e !== null && e > 1) expect(capMax[i], `ref ${i} (engine ${e}) carries its cap_max`).not.toBeNull();
          if (capMax[i] !== null) expect(capMax[i] as number, `ref ${i}: engine ${e}, rate_max ${rateMax[i]}`).toBeLessThanOrEqual(capMaxReported(max));
        }
      } else {
        expect(Number(summary.data.rate_max)).toBe(1);
        expect(summary.data.engine_rate_max).toBeUndefined();
      }
    } finally {
      // The app keeps the key in its settings: whatever happened, it does not stay on disk.
      try {
        await sokuji.kill();
      } finally {
        forgetSecrets(userData);
        fs.rmSync(`${userData}/Local Storage`, { recursive: true, force: true });
      }
    }
  });
}
