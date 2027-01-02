import type { Page } from '@playwright/test';
import { baseStorage, forgetSecrets, mainAction, type Sokuji } from '../support/app';
import { readHistory } from '../support/history';
import { enterSecret } from '../support/keys';
import { clip, heardAndTranslated, PAUSES_MS, say, SENTENCES } from '../support/speech';
import { expect, test } from '../support/test';

// Tagged @real: these talk to Gemini itself with a key from E2E_GEMINI_KEY, so they are left out of `npm run e2e`
// and run with `npm run e2e:real`. Each is skipped without the key.
//
// Gemini Transcribe transcribes Japanese speech alone, Gemini's text model translates what it heard into English,
// and Edge reads the translations aloud. The first test is a short session: the sentences heard and translated, the
// connection configured for transcription only. The second holds a session past Gemini's ten-minute session limit
// (E2E_GEMINI_TRANSCRIBE_MINUTES, 11 by default): the app moves to a fresh connection before the limit without the
// user seeing a reconnect, and the speech before and after the move is heard. E2E_GEMINI_TRANSCRIBE_MODEL runs both on
// another of the key's transcription models, picked in Gemini Transcribe's options before the session; unset, the
// default model runs.

const KEY = process.env.E2E_GEMINI_KEY ?? '';
const MINUTES = Number(process.env.E2E_GEMINI_TRANSCRIBE_MINUTES ?? 11);
/** The transcription model to run instead of the default; '' for the default. */
const MODEL = process.env.E2E_GEMINI_TRANSCRIBE_MODEL ?? '';
const LIVE_PATH = /BidiGenerateContent$/;

// The key is typed into the app: a trace or a screenshot would keep it.
test.use({ trace: 'off', screenshot: 'off' });

const seed = () => ({
  storage: {
    ...baseStorage('gemini_transcribe'),
    'settings.lineup': JSON.stringify({ version: 2, stages: { transcription: 'gemini_transcribe', translation: 'gemini_text', speech: 'edge', summarisation: null } }),
    'settings.common.sourceLanguage': 'ja',
    'settings.common.targetLanguage': 'en',
    'settings.common.keepReplayAudio': 'true',
    'e2e.mic': 'speech',
  },
});

/** The key goes in the way a user puts it in: Settings, Accounts and keys, Google Gemini, then its check. */
async function addKey(page: Page): Promise<void> {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^Accounts and keys/ }).click();
  const group = page.getByRole('group', { name: 'Google Gemini', exact: true });
  await group.getByRole('button', { name: 'Add key' }).click();
  await enterSecret(group.getByLabel('API key', { exact: true }), KEY);
  await group.getByRole('button', { name: 'Validate' }).click();
  await page.keyboard.press('Escape');
}

/** The model is picked the way a user picks it: Settings, Session and audio, Gemini Transcribe's options on the Transcription card. */
async function pickModel(page: Page, model: string): Promise<void> {
  await page.locator('[data-tour="settings-button"]').click();
  await page.getByRole('navigation').getByRole('button', { name: /^Session and audio/ }).click();
  const transcription = page.getByRole('combobox', { name: 'Transcription', exact: true });
  await expect(transcription).toHaveValue('gemini_transcribe');
  const card = page.locator('.lineup-stage').filter({ has: transcription });
  await card.getByRole('button', { name: 'Gemini Transcribe options' }).click();
  const select = card.getByRole('combobox', { name: 'Model' });
  // Listed once the key's check has answered.
  await expect(select.locator(`option[value="${model}"]`)).toHaveCount(1, { timeout: 60_000 });
  await select.selectOption(model);
  // A string setting is kept as it is; read as JSON too, should that change.
  const stored = () => page.evaluate(() => {
    const raw = localStorage.getItem('settings.geminiTranscribe.model');
    try { return JSON.parse(raw ?? 'null') as unknown; } catch { return raw; }
  });
  await expect.poll(stored).toBe(model);
  await page.keyboard.press('Escape');
}

/** The key, then the model asked for, if any. */
async function prepare(page: Page): Promise<void> {
  await addKey(page);
  if (MODEL) await pickModel(page, MODEL);
}

interface LiveSockets {
  /** Every Live connection opened, in order. */
  opened: number;
  /** The setup each one sent first (it holds no key: the key is in the address, which is not kept). */
  setups: Record<string, unknown>[];
  /** When each final transcription arrived, in ms since the test began. */
  finals: number[];
}

function liveSocketsOf(page: Page, t0: number): LiveSockets {
  const seen: LiveSockets = { opened: 0, setups: [], finals: [] };
  page.on('websocket', (socket) => {
    let path = '';
    try { path = new URL(socket.url()).pathname; } catch { return; }
    if (!LIVE_PATH.test(path)) return;
    seen.opened += 1;
    let first = true;
    socket.on('framesent', (frame) => {
      if (!first || typeof frame.payload !== 'string') return;
      first = false;
      try { seen.setups.push((JSON.parse(frame.payload) as { setup: Record<string, unknown> }).setup); } catch { seen.setups.push({}); }
    });
    socket.on('framereceived', (frame) => {
      const text = typeof frame.payload === 'string' ? frame.payload : frame.payload.toString('utf8');
      if (text.includes('"inputTranscription"')) seen.finals.push(Date.now() - t0);
    });
  });
  return seen;
}

/** The median and the largest of the delays from each sentence's end to the first final after it. */
function finalDelays(ends: readonly number[], finals: readonly number[]): { median: number; max: number; missing: number } {
  const delays: number[] = [];
  let missing = 0;
  ends.forEach((end, i) => {
    const next = ends[i + 1] ?? Infinity;
    const first = finals.find((at) => at >= end && at < next);
    if (first === undefined) missing += 1;
    else delays.push(first - end);
  });
  delays.sort((a, b) => a - b);
  return { median: delays[Math.floor(delays.length / 2)] ?? -1, max: delays[delays.length - 1] ?? -1, missing };
}

/** From now on the page notes the first "Reconnecting" it shows, however briefly; `reconnectingShown` reads it. */
async function watchReconnecting(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { e2eReconnecting: string | null };
    w.e2eReconnecting = null;
    const look = () => {
      if (w.e2eReconnecting !== null) return;
      const text = document.body.textContent ?? '';
      const at = text.search(/Reconnecting/);
      if (at >= 0) w.e2eReconnecting = text.slice(at, at + 60);
    };
    look();
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
}

/** What the page showed of "Reconnecting" since `watchReconnecting`; null when it never showed it. */
const reconnectingShown = (page: Page) => page.evaluate(() => (window as unknown as { e2eReconnecting: string | null }).e2eReconnecting);

async function startSession(page: Page): Promise<void> {
  await expect(mainAction(page)).toBeEnabled({ timeout: 60_000 });
  await mainAction(page).click();
  await expect(mainAction(page)).toHaveText(/^\s*(End Session|Stop)\s*$/, { timeout: 90_000 });
}

async function endSession(page: Page): Promise<void> {
  await mainAction(page).click();
  await expect(mainAction(page)).toHaveText(/^\s*(Start Session|Start)\s*$/, { timeout: 60_000 });
}

function checkRecord(sokuji: Sokuji, spoken: readonly number[]): { heard: number; translated: number } {
  const stored = readHistory(sokuji.userData);
  expect(stored).toHaveLength(1);
  const [record] = stored;
  expect(record.state).toBe('closed');
  const services = JSON.parse(record.services) as { stages?: Record<string, string>; models?: Record<string, string> };
  expect(services.stages).toEqual({ transcription: 'gemini_transcribe', translation: 'gemini_text', speech: 'edge' });
  if (MODEL) expect(services.models?.asrModel).toBe(MODEL);
  else expect(services.models?.asrModel ?? '').toMatch(/transcribe-live/);
  const counts = heardAndTranslated(record, spoken);
  test.info().annotations.push({ type: 'sentences said / heard / translated', description: `${spoken.length} / ${counts.heard} / ${counts.translated}` });
  const enough = Math.ceil(spoken.length * 0.9);
  expect(counts.heard).toBeGreaterThanOrEqual(enough);
  expect(counts.translated).toBeGreaterThanOrEqual(enough);
  return counts;
}

function checkSetups(live: LiveSockets): void {
  expect(live.setups.length).toBeGreaterThan(0);
  for (const setup of live.setups) {
    if (MODEL) expect(setup.model).toBe(`models/${MODEL}`);
    else expect(String(setup.model)).toMatch(/^models\/.*transcribe-live/);
    expect(setup.inputAudioTranscription).toMatchObject({ languageCodes: ['ja-JP'] });
    expect(setup).not.toHaveProperty('outputAudioTranscription');
    expect(setup).not.toHaveProperty('speechConfig');
  }
}

test('@real Gemini Transcribe hears Japanese, Gemini\'s text model translates it, and Edge reads it aloud', async ({ launchApp }) => {
  test.skip(!KEY, 'E2E_GEMINI_KEY is not set');
  test.setTimeout(10 * 60_000);
  const sokuji = await launchApp({ seed: seed() });
  const { page } = sokuji;
  try {
    await prepare(page);
    sokuji.errors.length = 0;
    const t0 = Date.now();
    const live = liveSocketsOf(page, t0);
    const clips = SENTENCES.map((sentence) => clip(sentence.file));
    await startSession(page);

    const spoken: number[] = [];
    const ends: number[] = [];
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < SENTENCES.length; i++) {
        spoken.push(i);
        await say(page, clips[i]);
        ends.push(Date.now() - t0);
        await page.waitForTimeout(PAUSES_MS[i]);
      }
      await expect(page.getByText(/umbrella/i).first()).toBeVisible({ timeout: 30_000 });
    }
    await page.waitForTimeout(8_000);
    await expect(page.getByRole('button', { name: "Play this item's audio", disabled: false }).first()).toBeVisible({ timeout: 30_000 });
    await endSession(page);
    await sokuji.close();

    checkRecord(sokuji, spoken);
    checkSetups(live);
    expect(live.opened).toBe(1);
    const delays = finalDelays(ends, live.finals);
    test.info().annotations.push({ type: 'end of speech → final (ms)', description: `median ${delays.median}, max ${delays.max}, sentences with no final before the next ${delays.missing}` });
    expect(sokuji.errors.filter((error) => error.startsWith('pageerror:'))).toEqual([]);
  } finally {
    await sokuji.kill();
    forgetSecrets(sokuji.userData);
  }
});

test(`@real a ${MINUTES}-minute Gemini Transcribe session moves to a fresh connection before the limit, unseen`, async ({ launchApp }) => {
  test.skip(!KEY, 'E2E_GEMINI_KEY is not set');
  test.setTimeout(MINUTES * 60_000 + 5 * 60_000);
  const sokuji = await launchApp({ seed: seed() });
  const { page } = sokuji;
  try {
    await prepare(page);
    sokuji.errors.length = 0;
    const t0 = Date.now();
    const live = liveSocketsOf(page, t0);
    const clips = SENTENCES.map((sentence) => clip(sentence.file));
    // A "Reconnecting" shown at any moment of the session, and gone again, still counts.
    await watchReconnecting(page);
    await startSession(page);
    const started = Date.now();

    // A sentence about every twenty seconds, for the whole session.
    const spoken: number[] = [];
    for (let n = 0; Date.now() - started < MINUTES * 60_000; n++) {
      const i = n % SENTENCES.length;
      spoken.push(i);
      await say(page, clips[i]);
      await page.waitForTimeout(20_000 - 3_000);
    }
    await page.waitForTimeout(8_000);
    await endSession(page);
    const reconnecting = await reconnectingShown(page);
    await sokuji.close();

    checkRecord(sokuji, spoken);
    checkSetups(live);
    test.info().annotations.push({ type: 'Live connections opened', description: String(live.opened) });
    expect(live.opened).toBeGreaterThanOrEqual(2);
    expect(reconnecting, 'a reconnect shown to the user').toBeNull();
    expect(sokuji.errors.filter((error) => error.startsWith('pageerror:'))).toEqual([]);
  } finally {
    await sokuji.kill();
    forgetSecrets(sokuji.userData);
  }
});
