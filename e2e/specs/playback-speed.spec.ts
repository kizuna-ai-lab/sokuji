import { baseStorage, mainAction } from '../support/app';
import { speedFrames } from '../support/playbackSpeed';
import { expect, test } from '../support/test';

// The built app (the E2E build, loaded from file:// as the packaged app is), the fake service's `flood` script — an
// exchange every two seconds, each with 2.6 s of speech holding a 0.6 s pause, so speech arrives at 1.3 times real
// time — and diagnostic logs on, so the run's speed frames reach the Logs panel. The stretch worker is the real
// one, in its own module worker with the WASM inlined.
const seed = (speed: { mode: 'auto' | 'fixed'; autoMax?: number; fixed?: number }) => ({
  storage: {
    ...baseStorage('fake'),
    'settings.fake.script': 'flood',
    'settings.common.diagnosticLogs': 'true',
    'settings.common.playbackSpeedMode': speed.mode,
    'settings.common.autoMaxSpeed': String(speed.autoMax ?? 1.5),
    'settings.common.fixedSpeed': String(speed.fixed ?? 1),
  },
});

test('in auto speed, speech that arrives faster than real time is trimmed and stretched in the built app: the logs say so, and the stretch worker never fell unavailable', async ({ launchApp }) => {
  test.setTimeout(150_000);
  const sokuji = await launchApp({ seed: seed({ mode: 'auto' }) });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(40_000);

  const frames = await speedFrames(sokuji);
  const refs = frames.filter((f) => f.type === 'playback.speed');
  expect(refs.length).toBeGreaterThan(5);
  expect(frames.some((f) => f.type === 'playback.speed.unavailable')).toBe(false);
  // The worker stretched: some ref's playback rate went above 1, and the pauses were trimmed.
  expect(Math.max(...refs.map((f) => Number(f.data.rate_max)))).toBeGreaterThan(1);
  expect(refs.reduce((sum, f) => sum + Number(f.data.trimmed_s), 0)).toBeGreaterThan(0);
  test.info().annotations.push({ type: 'rate_max / refs', description: `${Math.max(...refs.map((f) => Number(f.data.rate_max)))} / ${refs.length}` });

  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });
  const ended = await speedFrames(sokuji, 'playback.speed.summary');
  const [summary] = ended.filter((f) => f.type === 'playback.speed.summary');
  expect(summary?.data.speed_mode).toBe('auto');
  expect(Number(summary.data.speed_setting)).toBe(1.5);
  expect(Number(summary.data.rate_max)).toBeGreaterThan(1);
  expect(Number(summary.data.stretched_s)).toBeGreaterThan(0);
  expect(Number(summary.data.stretch_fallbacks)).toBe(0);
  expect(sokuji.errors).toEqual([]);
});

test('at a fixed 1.0, the same flood is neither trimmed nor stretched', async ({ launchApp }) => {
  test.setTimeout(150_000);
  const sokuji = await launchApp({ seed: seed({ mode: 'fixed', fixed: 1 }) });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(40_000);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });

  const frames = await speedFrames(sokuji, 'playback.speed.summary');
  const refs = frames.filter((f) => f.type === 'playback.speed');
  expect(refs.length).toBeGreaterThan(5);
  expect(frames.some((f) => f.type === 'playback.speed.unavailable')).toBe(false);
  for (const f of refs) {
    expect(Number(f.data.rate_max)).toBe(1);
    expect(Number(f.data.trimmed_s)).toBe(0);
  }
  const [summary] = frames.filter((f) => f.type === 'playback.speed.summary');
  expect(summary?.data.speed_mode).toBe('fixed');
  expect(Number(summary.data.speed_setting)).toBe(1);
  expect(Number(summary.data.stretched_s)).toBe(0);
  expect(Number(summary.data.trimmed_s)).toBe(0);
  expect(sokuji.errors).toEqual([]);
});

test('at a fixed 1.5, the summary says fixed, the mean rate is 1.5 within 0.05, and no stretch failed', async ({ launchApp }) => {
  test.setTimeout(150_000);
  const sokuji = await launchApp({ seed: seed({ mode: 'fixed', fixed: 1.5 }) });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(40_000);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });

  const frames = await speedFrames(sokuji, 'playback.speed.summary');
  expect(frames.some((f) => f.type === 'playback.speed.unavailable')).toBe(false);
  const [summary] = frames.filter((f) => f.type === 'playback.speed.summary');
  expect(summary?.data.speed_mode).toBe('fixed');
  expect(Number(summary.data.speed_setting)).toBe(1.5);
  expect(Number(summary.data.rate_mean)).toBeGreaterThan(1.45);
  expect(Number(summary.data.rate_mean)).toBeLessThan(1.55);
  expect(Number(summary.data.stretch_fallbacks)).toBe(0);
  expect(sokuji.errors).toEqual([]);
});
