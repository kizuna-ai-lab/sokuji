import { baseStorage, mainAction } from '../support/app';
import { catchUpFrames } from '../support/catchUp';
import { expect, test } from '../support/test';

// The built app (the E2E build, loaded from file:// as the packaged app is), the fake service's `flood` script — an
// exchange every two seconds, each with 2.6 s of speech holding a 0.6 s pause, so speech arrives at 1.3 times real
// time — and diagnostic logs on, so the run's catch-up frames reach the Logs panel. The stretch worker is the real
// one, in its own module worker with the WASM inlined.
const seed = (catchUp: boolean) => ({
  storage: {
    ...baseStorage('fake'),
    'settings.fake.script': 'flood',
    'settings.common.diagnosticLogs': 'true',
    'settings.common.playbackCatchUp': String(catchUp),
  },
});

test('speech that arrives faster than real time is trimmed and stretched in the built app: the logs say so, and the stretch worker never fell unavailable', async ({ launchApp }) => {
  test.setTimeout(150_000);
  const sokuji = await launchApp({ seed: seed(true) });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(40_000);

  const frames = await catchUpFrames(sokuji);
  const refs = frames.filter((f) => f.type === 'playback.catch_up');
  expect(refs.length).toBeGreaterThan(5);
  expect(frames.some((f) => f.type === 'playback.catch_up.unavailable')).toBe(false);
  // The worker stretched: some ref's playback rate went above 1, and the pauses were trimmed.
  expect(Math.max(...refs.map((f) => Number(f.data.rate_max)))).toBeGreaterThan(1);
  expect(refs.reduce((sum, f) => sum + Number(f.data.trimmed_s), 0)).toBeGreaterThan(0);
  test.info().annotations.push({ type: 'rate_max / refs', description: `${Math.max(...refs.map((f) => Number(f.data.rate_max)))} / ${refs.length}` });

  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });
  const ended = await catchUpFrames(sokuji, 'playback.catch_up.summary');
  const [summary] = ended.filter((f) => f.type === 'playback.catch_up.summary');
  expect(summary?.data.enabled).toBe(true);
  expect(Number(summary.data.rate_max)).toBeGreaterThan(1);
  expect(Number(summary.data.stretched_s)).toBeGreaterThan(0);
  expect(Number(summary.data.stretch_fallbacks)).toBe(0);
  expect(sokuji.errors).toEqual([]);
});

test('with the setting off, the same flood is neither trimmed nor stretched', async ({ launchApp }) => {
  test.setTimeout(150_000);
  const sokuji = await launchApp({ seed: seed(false) });
  const { page } = sokuji;
  await expect(mainAction(page)).toBeEnabled({ timeout: 30_000 });
  await mainAction(page).click();
  await page.waitForTimeout(40_000);
  await mainAction(page).click();
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });

  const frames = await catchUpFrames(sokuji, 'playback.catch_up.summary');
  const refs = frames.filter((f) => f.type === 'playback.catch_up');
  expect(refs.length).toBeGreaterThan(5);
  expect(frames.some((f) => f.type === 'playback.catch_up.unavailable')).toBe(false);
  for (const f of refs) {
    expect(Number(f.data.rate_max)).toBe(1);
    expect(Number(f.data.trimmed_s)).toBe(0);
  }
  const [summary] = frames.filter((f) => f.type === 'playback.catch_up.summary');
  expect(summary?.data.enabled).toBe(false);
  expect(Number(summary.data.stretched_s)).toBe(0);
  expect(Number(summary.data.trimmed_s)).toBe(0);
  expect(sokuji.errors).toEqual([]);
});
