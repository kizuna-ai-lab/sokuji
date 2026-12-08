// The stages a run hands its conversation, through the stores: a line-up with Translate off names no translation or
// speech, and the same line-up with it on names them. This is the chain `stageIdsFor` -> the run's shape -> the
// conversation's info that `transcribedOnly` reads, so what the panel and the subtitle window say about "this run
// only transcribed" rests on the real run, not a conversation put together by a test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../services/ServiceFactory', () => ({
  ServiceFactory: {
    getSettingsService: () => ({
      getSetting: async (_key: string, def: unknown) => def,
      setSetting: async () => ({ success: true }),
    }),
  },
}));
vi.mock('../lib/audio/appAudio', async (importOriginal) => {
  const queue = () => ({ position: () => null, pending: 0, subscribe: () => () => {} });
  const playback = {
    queues: { speaker: queue(), participant: queue(), replay: queue() },
    audio: vi.fn(() => []), held: vi.fn(), clear: vi.fn(), live: vi.fn(), passthrough: vi.fn(), onVoiceIdle: vi.fn(() => () => {}),
    onClipReport: vi.fn(() => () => {}), backlogS: vi.fn(() => 0),
    ttsTap: { read: () => new Float32Array(0) },
    meter: vi.fn(() => null),
  };
  return { ...(await importOriginal<typeof import('../lib/audio/appAudio')>()), getAppAudio: vi.fn(async () => ({ playback, testTone: async () => {} })) };
});

import { createVirtualClock } from '../lib/contract/clock';
import { E2E_CAPS } from '../lib/lineup/catalog.testing';
import { registerCatalog } from '../lib/lineup/catalog';
import { transcribedOnly } from '../lib/session/conversationSet';
import { fakeTranscriberProvider } from '../providers/fake/transcriber';
import { fakeTranslatorProvider } from '../providers/fake/translator';
import { fakeVoiceProvider } from '../providers/fake/voice';
import { createFakeSource } from '../providers/fake/source';
import useAudioStore from '../stores/audioStore';
import { useLineUpStore } from '../stores/lineUpStore';
import { useProviderStore } from '../stores/providerStore';
import { createAppSession } from './session';

// The catalog of the E2E build, which names the fakes: this file's own, so no other file's reads change.
registerCatalog(E2E_CAPS);

const providersBefore = useProviderStore.getState();
const audioBefore = useAudioStore.getState();
const lineUpBefore = useLineUpStore.getState();

beforeEach(async () => {
  useProviderStore.setState({ entries: {}, intent: undefined, readiness: {}, legs: ['speaker'] });
  useAudioStore.setState({ mode: 'speaker', selectedInputDevice: null });
  for (const p of [fakeTranscriberProvider, fakeTranslatorProvider, fakeVoiceProvider]) await useProviderStore.getState().load(p as never);
  // The translator translates from one stated language: the transcriber's pair names it.
  useProviderStore.getState().setPair(fakeTranscriberProvider as never, { source: 'en', target: 'ja' });
});
afterEach(() => {
  useProviderStore.setState(providersBefore, true);
  useAudioStore.setState(audioBefore, true);
  useLineUpStore.setState(lineUpBefore, true);
});

async function runWith(transcriptionOnly: boolean) {
  useLineUpStore.setState({
    lineUp: { transcription: 'fake_transcriber', translation: 'fake_translator', speech: 'fake_voice', summarisation: null, transcriptionOnly },
    stored: true, unstoredProvider: null, locked: false,
  });
  const clock = createVirtualClock(0);
  const session = createAppSession({ clock, newSessionId: () => 'run1', capture: () => async () => createFakeSource(clock), microphoneRequired: () => false });
  session.setBridges({ track: vi.fn() });
  await session.runner.start();
  const info = session.runner.conversation.info;
  const phase = session.runner.state.getState().phase;
  await session.runner.stop();
  await session.runner.settled();
  return { info, phase };
}

describe('the stages a run hands its conversation', () => {
  it('a line-up with Translate off hands the conversation stages with no translation or speech', async () => {
    const { info, phase } = await runWith(true);
    expect(phase).toBe('running');
    expect(info!.stages).toEqual({ transcription: 'fake_transcriber', translation: null, speech: null });
    expect(transcribedOnly(info)).toBe(true);
  });

  it('the same line-up with Translate on names every stage, and is not one that only transcribed', async () => {
    const { info, phase } = await runWith(false);
    expect(phase).toBe('running');
    expect(info!.stages).toEqual({ transcription: 'fake_transcriber', translation: 'fake_translator', speech: 'fake_voice' });
    expect(transcribedOnly(info)).toBe(false);
  });
});
