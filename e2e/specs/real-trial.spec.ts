import path from 'node:path';
import type { Page } from '@playwright/test';
import { soundSpans } from '../../src/lib/trial/speech';
import { baseStorage, forgetSecrets, type Sokuji } from '../support/app';
import { readHistory } from '../support/history';
import { enterSecret } from '../support/keys';
import { clip, say } from '../support/speech';
import { expect, test } from '../support/test';
import { again, openTrial, outputs, readTrial, record, samplesOf, tryOver, watchOutputs } from '../support/trial';

// Tagged @real: left out of `npm run e2e`, run by `npm run e2e:real`. The Trial tab (Settings, Session and audio) against
// real line-ups, for what the fake service cannot show: whether its picture is true. Three Japanese sentences are
// recorded once and run again with each of
//   1. a service that cuts speech into sentences (Soniox, E2E_SONIOX_KEY): every line stands where a sentence ended, the
//      repeat agrees with the first try, and a shorter wait before speaking is seen in its lane;
//   2. a service that never cuts (Gemini Live Translate, E2E_GEMINI_KEY): arrivals and no line;
//   3. this device (the native engine, E2E_NATIVE_PROFILE: see real-native-session.spec.ts for how to fill it).
// Each also leaves nothing in History and plays nothing while it runs. Under a minute of service use a test; the app's
// sound is dropped before the computer's devices.

// The keys are typed into the app: a trace or a picture would keep them.
test.use({ trace: 'off', screenshot: 'off' });

const SONIOX_KEY = process.env.E2E_SONIOX_KEY ?? '';
const GEMINI_KEY = process.env.E2E_GEMINI_KEY ?? '';
const PROFILE = process.env.E2E_NATIVE_PROFILE ?? '';

/** What is said, and the pause after it: longer than any inside a sentence. */
const SAID = [{ file: 'umbrella', pauseMs: 1600 }, { file: 'book', pauseMs: 1800 }, { file: 'train', pauseMs: 700 }] as const;
/** Silence this long in the recording is between two sentences. */
const PAUSE_MS = 700;
/** A line this far from a sentence's end is not at it. */
const NEAR_MS = 500;
/** How far the repeat may be from the first try, on average: the services vary by a few tenths. */
const AGREES_MS = 800;

const storage = (provider: string, more: Record<string, string> = {}): Record<string, string> => ({
  ...baseStorage(provider),
  'settings.common.sourceLanguage': 'ja',
  'settings.common.targetLanguage': 'en',
  'settings.common.turnMode': 'auto',
  'audio.mode': 'speaker',
  'e2e.mic': 'speech',
  ...more,
});

const openSettings = async (page: Page, category: RegExp) => {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: category }).click();
};

/** Records the sentences and waits for the end of the first try. */
async function firstTry(page: Page) {
  await record(page);
  await page.waitForTimeout(500);
  for (const { file, pauseMs } of SAID) {
    await say(page, clip(file));
    await page.waitForTimeout(pauseMs);
  }
  await page.getByRole('button', { name: 'I have finished speaking' }).click();
  return tryOver(page);
}

/** Where the sentences of the last recording ended, from its own sound. */
async function sentenceEnds(page: Page): Promise<number[]> {
  const { recordings } = await readTrial(page);
  const spans = soundSpans(samplesOf(recordings[recordings.length - 1].pcm));
  return spans.filter((s, i) => i === spans.length - 1 || spans[i + 1].startMs - s.endMs >= PAUSE_MS).map((s) => s.endMs);
}

/** The blocks and lines on show: what each says it is, in seconds as the tab writes them. */
const labels = (page: Page) => page.locator('.trial-block, .trial-cut').evaluateAll((all) => all.map((el) => el.getAttribute('aria-label') ?? ''));
/** Where the lines stand. */
const lines = async (page: Page) => (await labels(page)).flatMap((l) => { const at = /^The service cut .*?([\d.]+) s/.exec(l); return at ? [Number(at[1]) * 1000] : []; });
/** How long the blocks of a kind last together. */
const lasting = async (page: Page, name: string) => (await labels(page)).filter((l) => l.startsWith(`${name}, `)).reduce((ms, l) => ms + Number(/, ([\d.]+) s/.exec(l)![1]) * 1000, 0);

/** A column of a try's row, in ms. */
async function inTable(page: Page, tryId: number, column: string): Promise<number> {
  const table = page.locator('#session-panel table').last();
  const heads = await table.getByRole('columnheader').allInnerTexts();
  const cell = table.getByRole('row').filter({ has: page.getByRole('button', { name: `Try ${tryId}`, exact: true }) }).getByRole('cell');
  // The first column is the row's own header or its first cell.
  const cells = await cell.allInnerTexts();
  return Number(/[\d.]+/.exec(cells[heads.indexOf(column) - (heads.length - cells.length)])?.[0] ?? NaN) * 1000;
}

async function expectTrueLines(page: Page) {
  const ends = await sentenceEnds(page);
  expect(ends, 'the recording holds the sentences').toHaveLength(SAID.length);
  const at = await lines(page);
  expect(at.length, 'the speech was cut').toBeGreaterThan(0);
  for (const ms of at) expect(Math.min(...ends.map((end) => Math.abs(end - ms))), `a line at ${ms} ms, the sentences ended at ${ends.join(', ')}`).toBeLessThanOrEqual(NEAR_MS);
}

/** The page logged nothing but what the step just done is expected to, which is forgotten: later, the same lines are errors. */
function onlyErrors(sokuji: Sokuji, expected: RegExp) {
  expect(sokuji.errors.filter((e) => !expected.test(e))).toEqual([]);
  sokuji.errors.length = 0;
}

/** What a trial must leave behind: no sound on any output, no record. */
async function expectNoTrace(sokuji: Sokuji, recordsBefore: number) {
  const made = await outputs(sokuji.page);
  // With none listened to, silence would prove nothing.
  expect(made.length, 'outputs listened to').toBeGreaterThan(0);
  for (const { sink, peak } of made) expect(peak, `sound on ${sink}`).toBe(0);
  await sokuji.close();
  expect(readHistory(sokuji.userData)).toHaveLength(recordsBefore);
}

test('@real trial: a service that cuts shows its cuts at the ends of the sentences, and a shorter wait as a shorter lane', async ({ launchApp }) => {
  test.skip(!SONIOX_KEY, 'E2E_SONIOX_KEY is not set');
  test.setTimeout(5 * 60_000);
  const sokuji = await launchApp({ muted: true, seed: { storage: storage('soniox', { 'settings.soniox.speechWaitMs': '2000' }) } });
  const { page, userData } = sokuji;
  try {
    await watchOutputs(page);
    await openSettings(page, /^Accounts and keys/);
    await page.getByRole('group', { name: 'Soniox', exact: true }).getByRole('button', { name: 'Add key' }).click();
    await enterSecret(page.getByPlaceholder('Soniox API key'), SONIOX_KEY);
    await page.getByRole('button', { name: 'Save and find its region' }).click();
    await expect(page.locator('.soniox-key__line')).toContainText(/Key works · Belongs to /, { timeout: 60_000 });
    await page.keyboard.press('Escape');
    // Finding the key's region asks every region, and those it does not belong to refuse it.
    onlyErrors(sokuji, /status of 401/);

    await openTrial(page);
    expect((await firstTry(page)).end).toBe('quiet');
    await expectTrueLines(page);
    const longWait = await lasting(page, 'Waiting for more words');

    expect((await again(page)).end).toBe('quiet');
    await expectTrueLines(page);
    expect(Math.abs(await inTable(page, 2, 'Average') - await inTable(page, 1, 'Average'))).toBeLessThanOrEqual(AGREES_MS);

    onlyErrors(sokuji, /^$/);
    await page.getByRole('tab', { name: 'Line-up' }).click();
    // The options measure how far each region is, with requests for no page in particular: over once each shows its time.
    await page.getByRole('button', { name: 'Soniox options' }).first().click();
    await expect.poll(() => page.locator('option', { hasText: / — (\d+ ms|unreachable)$/ }).count(), { timeout: 30_000 }).toBeGreaterThan(0);
    onlyErrors(sokuji, /status of 404|net::ERR_ABORTED/);
    await page.getByRole('button', { name: 'Soniox options' }).last().click();
    await page.getByRole('slider', { name: 'Wait before speaking' }).fill('200');
    await page.getByRole('tab', { name: 'Trial' }).click();
    await again(page);
    const shortWait = await lasting(page, 'Waiting for more words');
    test.info().annotations.push({ type: 'waiting for more words', description: `${longWait} ms at 2.0 s, ${shortWait} ms at 0.2 s` });
    expect(shortWait, 'the lane follows the setting').toBeLessThan(longWait);

    expect(sokuji.errors).toEqual([]);
    await expectNoTrace(sokuji, 0);
  } finally {
    await sokuji.kill();
    forgetSecrets(userData);
  }
});

test('@real trial: a service that never cuts shows what arrives, and no cut', async ({ launchApp }) => {
  test.skip(!GEMINI_KEY, 'E2E_GEMINI_KEY is not set');
  test.setTimeout(4 * 60_000);
  const sokuji = await launchApp({ muted: true, seed: { storage: storage('gemini') } });
  const { page, userData } = sokuji;
  try {
    await watchOutputs(page);
    await openSettings(page, /^Accounts and keys/);
    const group = page.getByRole('group', { name: 'Google Gemini', exact: true });
    await group.getByRole('button', { name: 'Add key' }).click();
    await enterSecret(group.getByLabel('API key', { exact: true }), GEMINI_KEY);
    await group.getByRole('button', { name: 'Validate' }).click();
    // Time for the key to be checked and kept before the page is left; that it was accepted shows when Record is enabled.
    await page.waitForTimeout(4_000);
    await page.keyboard.press('Escape');
    await openTrial(page);
    for (const run of [() => firstTry(page), () => again(page)]) {
      const done = await run();
      expect(done.end).toBe('quiet');
      expect(done.plan.streams, 'the default model translates as it listens').toBe(true);
      expect(await lines(page)).toEqual([]);
      expect(await lasting(page, 'Translated speech')).toBeGreaterThan(0);
      expect(await inTable(page, done.id, 'First translation')).toBeGreaterThan(0);
    }
    expect(sokuji.errors).toEqual([]);
    await expectNoTrace(sokuji, 0);
  } finally {
    await sokuji.kill();
    forgetSecrets(userData);
  }
});

test('@real trial: on this device the pause a cut waited for is seen', async ({ launchApp }) => {
  test.skip(!PROFILE, 'E2E_NATIVE_PROFILE is not set');
  if (!path.isAbsolute(PROFILE) || path.basename(PROFILE).startsWith('sokuji-e2e-')) throw new Error('E2E_NATIVE_PROFILE must be an absolute path not named sokuji-e2e-*: such a directory is deleted when a test passes');
  test.setTimeout(8 * 60_000);
  const wanted = storage('local_native', {
    'settings.localNative.selections': JSON.stringify({ 'ja→en': { asr: { modelId: 'whisper-base' }, translation: { modelId: 'qwen2.5-0.5b' }, tts: { modelId: 'pocket-tts-en' } } }),
  });
  const recordsBefore = readHistory(PROFILE).length;
  // The engine never reaches the hub: what it needs is on disk.
  const sokuji = await launchApp({ muted: true, userData: PROFILE, seed: { storage: wanted }, env: { HF_HUB_OFFLINE: '1' } });
  const { page } = sokuji;
  // A profile seeded by an earlier launch keeps its settings: the ones this run depends on are written each time.
  await page.evaluate((entries) => { for (const [key, value] of Object.entries(entries)) localStorage.setItem(key, value); }, wanted);
  await sokuji.app.evaluate(({ session }) => session.defaultSession.flushStorageData());
  await watchOutputs(page);

  await openTrial(page);
  expect((await firstTry(page)).end).toBe('quiet');
  await expectTrueLines(page);
  // A cut is made after a pause, so it is never at once.
  expect(await lasting(page, 'Waiting for the sentence to be over')).toBeGreaterThan(300 * (await lines(page)).length);
  expect((await again(page)).end).toBe('quiet');
  await expectTrueLines(page);
  // Not the average: the first try of a run warms the voice up.
  expect(Math.abs(await inTable(page, 2, 'After you stop') - await inTable(page, 1, 'After you stop'))).toBeLessThanOrEqual(AGREES_MS);
  expect(sokuji.errors).toEqual([]);
  await expectNoTrace(sokuji, recordsBefore);
});
