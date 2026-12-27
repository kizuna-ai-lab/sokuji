// src/lib/session/run.optimize.test.ts
//
// End-to-end over the runner, composite wiring and review store port: polish runs after a closed translation and
// before `SpeechSession.speak`, review holds the resulting clips under `leg:ref`, and every failure, Skip, Clear
// and Stop rule of `optimizeSpeech` holds against the real state machine.
import { describe, expect, it, vi } from 'vitest';
import type { AdapterEvents, AdapterSession } from '../contract/adapter';
import type { OutletName } from '../audio/outlets';
import { createVirtualClock } from '../contract/clock';
import { FAKE_LANGUAGES, FAKE_WHOLE, fakeProvider } from '../../providers/fake/provider';
import { FAKE_DEFAULTS } from '../../providers/fake/settings';
import { createFakeSource } from '../../providers/fake/source';
import {
  separatePlan, shapeWith, stubSpeechUnit, stubTextUnit, stubTranslationUnit,
  textAndSpeechPlan, type StubCalls, withWhole,
} from '../plan/testing';
import type { SharedSettings } from '../run/types';
import type { TextModelTransport } from '../textModel/client';
import { DEFAULT_OPTIMIZE_INSTRUCTION, type TextModelOptimizeTarget } from '../textModel/optimize';
import { createRunner } from './runner';
import { MAX_PENDING_REVIEW_BYTES } from './run';
import type { PlaybackPort, SpeechReviewItem } from './ports';
import type { RunShape } from './types';

const chatBody = (content: string) => JSON.stringify({ choices: [{ message: { content } }] });

interface FakeModel {
  transport: TextModelTransport;
  calls: Array<{ body: Record<string, unknown>; signal: AbortSignal }>;
  respond(index: number, content: string): Promise<void>;
  status(index: number, status: number): Promise<void>;
}

function fakeModel(): FakeModel {
  const calls: FakeModel['calls'] = [];
  const pending: Array<(r: { status: number; text(): Promise<string> }) => void> = [];
  const transport: TextModelTransport = (_url, init) => new Promise((resolve) => {
    const body = JSON.parse(init.body ?? '{}') as Record<string, unknown>;
    calls.push({ body, signal: init.signal });
    pending.push(resolve);
  });
  const reply = (index: number, status: number, raw: string): void => {
    const resolve = pending[index];
    if (!resolve) throw new Error(`No optimization request at index ${index}`);
    resolve({ status, text: async () => raw });
  };
  return {
    transport,
    calls,
    async respond(index, content) {
      reply(index, 200, chatBody(content));
      await flush();
    },
    async status(index, status) {
      reply(index, status, JSON.stringify({ error: { message: `HTTP ${status}` } }));
      await flush();
    },
  };
}


const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

interface OptSetup {
  legs?: RunShape['legs'];
  review?: boolean;
  optimize?: boolean;
  withTarget?: boolean;
  textOnly?: boolean;
  planKind?: 'textAndSpeech' | 'separate';
  optimizeTarget?: TextModelOptimizeTarget;
  optimizePrompt?: string;
  sharedWords?: SharedSettings['words'];
  textSession?: Partial<AdapterSession>;
}

function setup(o: OptSetup = {}) {
  const clock = createVirtualClock(0);
  const calls: StubCalls = [];
  const unitProvider = (id: string) => ({
    id,
    languages: FAKE_LANGUAGES,
    credentials: { keys: [], fields: () => [], read: () => ({}) },
  });
  const text = stubTextUnit(calls, { provider: unitProvider('stub_text'), ...(o.textSession ? { session: o.textSession } : {}) });
  const translation = stubTranslationUnit(calls, { provider: unitProvider('stub_translation') });
  const voice = stubSpeechUnit(calls, { answers: false, provider: unitProvider('stub_voice') });
  const textPlanned = text.planned;
  const voicePlanned = voice.planned;
  const transPlanned = translation.planned;
  const plan = o.planKind === 'separate'
    ? separatePlan(textPlanned, transPlanned, voicePlanned)
    : textAndSpeechPlan(textPlanned, voicePlanned);

  const model = o.optimizeTarget ? undefined : fakeModel();
  const target: TextModelOptimizeTarget | undefined = o.optimizeTarget ?? (o.withTarget === false ? undefined : {
    service: 'openai', model: 'gpt-test', apiKey: 'sk-test', reasoning: 'lowest', maxTokens: 1024, transport: model!.transport,
  });

  const accounts: RunShape['accounts'] = Object.fromEntries(plan.units.map((p) => [p.provider.id, { settings: {}, credentials: {} }]));
  const stageIds = {
    transcription: plan.byStage.transcription!.provider.id,
    translation: plan.byStage.translation!.provider.id,
    speech: plan.byStage.speech!.provider.id,
  };

  const shape: RunShape = {
    plan,
    accounts,
    lineUp: stageIds,
    pair: { source: 'en', target: 'ja' },
    legs: o.legs ?? ['speaker'],
    turnMode: 'auto',
    textOnly: o.textOnly ?? false,
    reviewSpeech: o.review ?? true,
    optimizeSpeech: o.optimize ?? true,
    ...(target ? { optimizeModel: target } : {}),
    ...(o.optimizePrompt !== undefined ? { optimizePrompt: o.optimizePrompt } : {}),
    participantSpeech: false,
    keepReplayAudio: true,
    shared: {
      pauses: { sourceSeconds: 1, translationSeconds: 1 },
      reversed: () => false,
      segmentation: { mode: 'off', sentencesPerRow: 0 },
      ...(o.sharedWords ? { words: o.sharedWords } : {}),
    },
    auth: { signedIn: false, getToken: async () => null },
  };

  let waiting: readonly SpeechReviewItem[] = [];
  const reviewUpdate = vi.fn((items: readonly SpeechReviewItem[]) => { waiting = items; });
  const reviewOutcome = vi.fn();
  const reviewClear = vi.fn(() => { waiting = []; });
  const playbackAudio = vi.fn<PlaybackPort['audio']>(() => []);
  const runner = createRunner({
    clock,
    platform: 'electron',
    readShape: () => shape,
    ensureReady: async () => ({ state: 'ready', models: [] }),
    persistIfUnchanged: () => {},
    openSource: async () => createFakeSource(clock),
    speechReview: { update: reviewUpdate, clear: reviewClear, outcome: reviewOutcome },
    playback: { audio: playbackAudio, held: () => {}, clear: () => {}, live: () => {} },
    analytics: { track: () => {} },
    newSessionId: () => 'opt-run',
  });

  const textStarts = text.starts;
  const speakerEvents = (): AdapterEvents => textStarts[0]!.events;
  const firstVoice = () => voice.voices[0]!;
  const voiceSpeaks = () => calls.filter((c) => c[0] === 'voice.speak');

  return {
    clock, runner, calls, text, translation, voice, model, playbackAudio, reviewClear, reviewOutcome, reviewUpdate, waiting: () => waiting,
    speakerEvents, firstVoice, voiceSpeaks,
  };
}

function exchange(events: AdapterEvents, ref: number, source: string, translation: string, origin: string): void {
  events.segmentOpened({ ref, side: 'source', origin });
  events.segmentText({ ref, text: source });
  events.segmentClosed({ ref, origin });
  events.segmentOpened({ ref: ref + 1, side: 'translation', origin });
  events.segmentText({ ref: ref + 1, text: translation });
  events.segmentClosed({ ref: ref + 1, origin });
}

describe('runner — optimize translation before review', () => {
  it('optimizes after close, speaks only the optimized text through TTS, and shows optimized plus original for Send', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello world.', 'もとの訳です。', 'o1');

    // Closed translation is listed in review at once, not sendable, and TTS has NOT been asked to synthesize the raw text.
    expect(h.waiting()).toHaveLength(1);
    expect(h.waiting()[0]).toMatchObject({
      leg: 'speaker', ref: 2, source: 'Hello world.', translation: 'もとの訳です。', ready: false, optimizing: true,
    });
    expect(h.voiceSpeaks()).toEqual([]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    expect(h.model!.calls).toHaveLength(1);
    const systemMsg = (h.model!.calls[0].body.messages as Array<{ content: string }>)[0].content;
    expect(systemMsg).toContain(DEFAULT_OPTIMIZE_INSTRUCTION);

    // Send while optimizing is a no-op.
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio).not.toHaveBeenCalled();

    await h.model!.respond(0, '自然で通順な訳文です。');
    // TTS asked once, with the optimized text and a span over that text; never with the raw translation.
    expect(h.voiceSpeaks()).toHaveLength(1);
    expect(h.voiceSpeaks()[0]).toEqual(['voice.speak', 'speaker', 2, '自然で通順な訳文です。', [0, '自然で通順な訳文です。'.length], 'ja', undefined]);
    expect(h.waiting()[0]).toMatchObject({
      leg: 'speaker', ref: 2, source: 'Hello world.', translation: '自然で通順な訳文です。',
      originalTranslation: 'もとの訳です。', ready: true,
    });
    expect(h.waiting()[0].optimizing).toBeUndefined();

    // TTS audio arrives after polish; it is held for review and only sent on Send.
    h.firstVoice().audio(2, [0, 5]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    expect(h.waiting()[0].ready).toBe(true);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    expect(h.playbackAudio.mock.calls[0][0]).toBe('speaker');
    expect(h.playbackAudio.mock.calls[0][1]).toBe(2);
    expect(h.waiting()).toEqual([]);
    await h.runner.stop();
  });

  it('reuses a configured prompt override and session word list in the optimization request', async () => {
    const h = setup({
      optimizePrompt: 'Custom house style: be brief.',
      sharedWords: { entries: [{ written: 'Sokuji' }], background: 'Launch meeting' },
    });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello.', '生の訳', 'o1');
    expect(h.model!.calls).toHaveLength(1);
    const systemMsg = (h.model!.calls[0].body.messages as Array<{ content: string }>)[0].content;
    expect(systemMsg).toContain('Custom house style: be brief.');
    expect(systemMsg).not.toContain(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(systemMsg).toContain('Keep these names and terms as written: Sokuji.');
    expect(systemMsg).toContain('Launch meeting');
    await h.runner.stop();
  });

  it('5 s timeout falls back to the original translation, marks review ready and speaks the original on Send', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Source', 'Original translation.', 'o1');
    expect(h.waiting()[0].ready).toBe(false);
    h.clock.advance(5000);
    await flush();
    expect(h.waiting()[0]).toMatchObject({ translation: 'Original translation.', ready: true });
    expect(h.voiceSpeaks()[0]).toContain('Original translation.');
    expect(h.model!.calls[0].signal.aborted).toBe(true);
    h.firstVoice().audio(2);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    await h.runner.stop();
  });

  it('API error falls back to the original translation ready in review', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Source', 'Raw 503', 'o1');
    await h.model!.status(0, 503);
    expect(h.waiting()[0]).toMatchObject({ translation: 'Raw 503', ready: true });
    expect(h.voiceSpeaks()[0]).toContain('Raw 503');
    await h.runner.stop();
  });

  it('Skip during optimization aborts the request, never speaks it and never brings it back', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Source', 'Skip me', 'o1');
    expect(h.waiting()).toHaveLength(1);
    h.runner.skipSpeech('speaker', 2);
    expect(h.model!.calls[0].signal.aborted).toBe(true);
    expect(h.waiting()).toEqual([]);
    await h.model!.respond(0, 'Late polished skip');
    h.firstVoice().audio(2);
    expect(h.voiceSpeaks()).toEqual([]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    expect(h.waiting()).toEqual([]);
    await h.runner.stop();
  });

  it('a sentence skipped with no speech yet, while optimizing or once ready, says it was not sent', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Skip while optimizing', 'o1');
    exchange(h.speakerEvents(), 3, 'Two', 'Skip once ready', 'o2');
    const [first, second] = h.waiting().map((i) => i.id);
    h.runner.skipSpeech('speaker', 2);
    expect(h.reviewOutcome.mock.calls).toEqual([[first, 'unsent']]);
    await h.model!.respond(1, 'Polished two');
    h.runner.skipSpeech('speaker', 4);
    expect(h.reviewOutcome.mock.calls).toEqual([[first, 'unsent'], [second, 'unsent']]);
    await h.runner.stop();
  });

  it('a sentence with no speech yet when the run stops says it was not sent, whether or not it was approved', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Approved early', 'o1');
    exchange(h.speakerEvents(), 3, 'Two', 'Still optimizing', 'o2');
    const [first, second] = h.waiting().map((i) => i.id);
    await h.model!.respond(0, 'Polished one');
    h.runner.approveSpeech('speaker', 2);
    await h.runner.stop();
    expect(h.reviewOutcome.mock.calls).toEqual([[first, 'unsent'], [second, 'unsent']]);
  });

  it('speech of a sent sentence that arrives while the run stops is kept for replay, without the polished ranges', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Raw sent', 'o1');
    exchange(h.speakerEvents(), 3, 'Two', 'Raw waiting', 'o2');
    await h.model!.respond(0, 'Polished sent');
    await h.model!.respond(1, 'Polished waiting');
    h.firstVoice().audio(2, [0, 4]);
    h.runner.approveSpeech('speaker', 2);
    const stopping = h.runner.stop();
    h.firstVoice().audio(2, [4, 13]);
    h.firstVoice().audio(4, [0, 4]);
    await stopping;
    const speechOf = (ref: number) => h.runner.conversation.snapshot()[0]!.segments.find((s) => s.side === 'translation' && s.ref === ref)!.speech;
    expect(speechOf(2)).toHaveLength(2);
    expect(speechOf(2).every((entry) => entry.pcm.byteLength > 0 && entry.range === undefined)).toBe(true);
    expect(speechOf(4).some((entry) => entry.pcm.byteLength > 0)).toBe(false);
  });

  it('Clear during optimization cancels in-flight work and later sentences still optimize cleanly', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First', 'First raw', 'o1');
    expect(h.waiting()).toHaveLength(1);
    h.runner.clear();
    expect(h.model!.calls[0].signal.aborted).toBe(true);
    expect(h.waiting()).toEqual([]);
    await h.model!.respond(0, 'Stale first');
    expect(h.voiceSpeaks()).toEqual([]);
    expect(h.waiting()).toEqual([]);

    exchange(h.speakerEvents(), 5, 'Second', 'Second raw', 'o2');
    expect(h.waiting()).toHaveLength(1);
    expect(h.waiting()[0]).toMatchObject({ ref: 6, translation: 'Second raw', ready: false, optimizing: true });
    await h.model!.respond(1, 'Second polished');
    expect(h.voiceSpeaks()).toHaveLength(1);
    expect(h.voiceSpeaks()[0]).toContain('Second polished');
    h.firstVoice().audio(6);
    h.runner.approveSpeech('speaker', 6);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    expect(h.playbackAudio.mock.calls[0][1]).toBe(6);
    await h.runner.stop();
  });

  it('Stop and abandon during optimization abort in-flight requests and clear review', async () => {
    for (const how of ['stop', 'abandon'] as const) {
      const h = setup();
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', 'Raw stop', 'o1');
      expect(h.waiting()).toHaveLength(1);
      if (how === 'stop') await h.runner.stop();
      else h.runner.abandon();
      expect(h.model!.calls[0].signal.aborted).toBe(true);
      expect(h.waiting()).toEqual([]);
      await h.model!.respond(0, 'After stop');
      expect(h.voiceSpeaks()).toEqual([]);
      expect(h.playbackAudio).not.toHaveBeenCalled();
    }
  });

  it('keeps approval bound to the approved optimized text: a source change re-holds later clips of the sentence', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Heard one', 'Raw one', 'o1');
    await h.model!.respond(0, 'Polished one');
    h.firstVoice().audio(2);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);

    // The source row changes under the approved review item: the sentence is no longer what was approved.
    h.speakerEvents().segmentText({ ref: 1, text: 'Heard one, corrected' });
    h.firstVoice().audio(2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    expect(h.waiting()).toHaveLength(1);
    expect(h.waiting()[0]).toMatchObject({ source: 'Heard one, corrected', translation: 'Polished one', ready: true });
    // And a further clip cannot jump the queue before Send.
    h.firstVoice().audio(2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(3);
    await h.runner.stop();
  });

  it('keeps waiting order by ref when a later sentence finishes optimizing first', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Raw one', 'o1');
    exchange(h.speakerEvents(), 10, 'Two', 'Raw two', 'o2');
    expect(h.waiting().map((i) => i.ref)).toEqual([2, 11]);
    // Second answers first, then its audio arrives while first is still optimizing.
    await h.model!.respond(1, 'Polished two');
    expect(h.waiting().map((i) => [i.ref, i.ready])).toEqual([[2, false], [11, true]]);
    h.firstVoice().audio(11);
    expect(h.waiting().map((i) => i.ref)).toEqual([2, 11]);
    await h.model!.respond(0, 'Polished one');
    expect(h.waiting().map((i) => i.ref)).toEqual([2, 11]);
    await h.runner.stop();
  });

  it('three-stage ASR -> translation -> TTS (`separatePlan`) also optimizes before speaking', async () => {
    const h = setup({ planKind: 'separate' });
    await h.runner.start();
    const tEvents = h.translation.sessions[0].events;
    h.speakerEvents().segmentOpened({ ref: 1, side: 'source', origin: 'u1' });
    h.speakerEvents().segmentText({ ref: 1, text: 'Hello.' });
    h.speakerEvents().segmentClosed({ ref: 1, origin: 'u1' });
    tEvents.translationOpened({ ref: 1, origin: 'u1' });
    tEvents.translationText({ ref: 1, text: '原稿の訳。', stableLen: 5 });
    tEvents.translationClosed({ ref: 1 });

    expect(h.voiceSpeaks()).toEqual([]);
    expect(h.model!.calls).toHaveLength(1);
    await h.model!.respond(0, '磨いた訳。');
    expect(h.voiceSpeaks()).toHaveLength(1);
    expect(h.voiceSpeaks()[0][3]).toBe('磨いた訳。');
    expect(h.waiting()[0]).toMatchObject({ translation: '磨いた訳。', originalTranslation: '原稿の訳。', ready: true });
    await h.runner.stop();
  });

  it('bypasses cleanly when optimize is off (default), textOnly is on, or no text model is configured', async () => {
    // 1. review off, optimize off -> speech plays directly, optimizer never called.
    {
      const h = setup({ review: false, optimize: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', '直接話す。', 'o1');
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['直接話す。']);
      expect(h.model!.calls).toEqual([]);
      h.firstVoice().audio(2);
      expect(h.playbackAudio).toHaveBeenCalledTimes(1);
      await h.runner.stop();
    }
    // 2. optimize off -> incremental normal review feed, optimizer never called.
    {
      const h = setup({ review: true, optimize: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', 'そのまま。', 'o1');
      expect(h.model!.calls).toEqual([]);
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['そのまま。']);
      h.firstVoice().audio(2);
      expect(h.waiting()[0]).toMatchObject({ translation: 'そのまま。', ready: true });
      expect(h.waiting()[0].optimizing).toBeUndefined();
      await h.runner.stop();
    }
    // 3. no text model configured (`optimizeModel` absent) -> review still holds and releases the original translation.
    {
      const h = setup({ review: true, optimize: true, withTarget: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', 'フォールバック不要。', 'o1');
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['フォールバック不要。']);
      h.firstVoice().audio(2);
      expect(h.waiting()[0]).toMatchObject({ translation: 'フォールバック不要。', ready: true });
      h.runner.approveSpeech('speaker', 2);
      expect(h.playbackAudio).toHaveBeenCalledTimes(1);
      await h.runner.stop();
    }
    // 4. textOnly on -> no optimizer, no TTS call.
    {
      const h = setup({ review: true, optimize: true, textOnly: true });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', '字幕だけ。', 'o1');
      expect(h.model!.calls).toEqual([]);
      expect(h.voiceSpeaks()).toEqual([]);
      await h.runner.stop();
    }
  });

  it('an end-to-end direct-audio leg (whole unit emitting its own audio) is never optimized and still reviews normally', async () => {
    const model = fakeModel();
    let legEvents: AdapterEvents | undefined;
    const provider = withWhole(fakeProvider, FAKE_WHOLE, {
      start: async (_req: unknown, events: AdapterEvents) => {
        legEvents = events;
        return { info: { transport: 'manual' }, appendAudio: () => {}, appendText: () => {}, beginTurn: () => {}, endTurn: () => {}, cancelTurn: () => {}, stop: async () => {} };
      },
    });
    const shape = shapeWith(provider, {
      settings: { ...FAKE_DEFAULTS }, credentials: { apiKey: '' },
      pair: { source: 'en', target: 'ja' }, legs: ['speaker'], turnMode: 'auto', textOnly: false,
      reviewSpeech: true, optimizeSpeech: true, optimizeModel: { ...modelTarget(model.transport) },
      participantSpeech: false, keepReplayAudio: true,
      shared: { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 } },
      auth: { signedIn: false, getToken: async () => null },
    });
    const clock = createVirtualClock(0);
    let waiting: readonly SpeechReviewItem[] = [];
    const playbackAudio = vi.fn<PlaybackPort['audio']>(() => []);
    const runner = createRunner({
      clock, platform: 'electron', readShape: () => shape,
      ensureReady: async () => ({ state: 'ready', models: [] }), persistIfUnchanged: () => {},
      openSource: async () => createFakeSource(clock),
      speechReview: { update: (items) => { waiting = items; }, clear: () => { waiting = []; } },
      playback: { audio: playbackAudio, held: () => {}, clear: () => {}, live: () => {} },
      analytics: { track: () => {} }, newSessionId: () => 'e2e-opt',
    });
    await runner.start();
    legEvents!.segmentOpened({ ref: 1, side: 'source', origin: 'x1' });
    legEvents!.segmentText({ ref: 1, text: 'Heard directly' });
    legEvents!.segmentClosed({ ref: 1, origin: 'x1' });
    legEvents!.segmentOpened({ ref: 2, side: 'translation', origin: 'x1' });
    legEvents!.segmentText({ ref: 2, text: 'Direct audio translation' });
    legEvents!.segmentClosed({ ref: 2, origin: 'x1' });
    legEvents!.audio({ ref: 2, pcm: new Int16Array(240) });

    expect(model.calls).toEqual([]);
    expect(waiting).toEqual([{ leg: 'speaker', ref: 2, id: expect.any(String), source: 'Heard directly', translation: 'Direct audio translation', ready: true }]);
    runner.approveSpeech('speaker', 2);
    expect(playbackAudio).toHaveBeenCalledTimes(1);
    await runner.stop();
  });
  it('optimizes only the last stableLen prefix and keeps fallback text, spoken range and review text on that slice', async () => {
    const fresh = setup();
    await fresh.runner.start();
    const e = fresh.speakerEvents();
    e.segmentOpened({ ref: 1, side: 'source', origin: 'a' });
    e.segmentText({ ref: 1, text: 'Half' });
    e.segmentClosed({ ref: 1, origin: 'a' });
    e.segmentOpened({ ref: 2, side: 'translation', origin: 'a' });
    e.segmentText({ ref: 2, text: '半分の', stableLen: 1, language: 'ja' });
    e.segmentClosed({ ref: 2, origin: 'a' });
    const messages = () => {
      const last = fresh.model!.calls[fresh.model!.calls.length - 1];
      return last.body.messages as Array<{ role: string; content: string }>;
    };
    expect(messages()[messages().length - 1].content).toBe('<heard>Half</heard>\n<translation>半</translation>');

    const polished = '磨いた半';
    await fresh.model!.respond(0, polished);
    expect(fresh.voiceSpeaks()[0]).toEqual(['voice.speak', 'speaker', 2, polished, [0, polished.length], 'ja', undefined]);
    expect(fresh.waiting()[0]).toMatchObject({ translation: polished, originalTranslation: '半分の', ready: true });

    // Abandoned row's timeout fallback also speaks and reviews only its stable prefix.
    e.segmentOpened({ ref: 4, side: 'translation', origin: 'b' });
    e.segmentText({ ref: 4, text: '甲乙丙', stableLen: 1, language: 'ja' });
    e.segmentClosed({ ref: 4, origin: 'b' });
    fresh.clock.advance(5000);
    await flush();
    expect(fresh.voiceSpeaks()[1]).toEqual(['voice.speak', 'speaker', 4, '甲', [0, 1], 'ja', undefined]);
    expect(fresh.waiting().find((i) => i.ref === 4)).toMatchObject({ translation: '甲', ready: true });
    // The row still shows the whole translation: the review says that only its start will be spoken.
    expect(fresh.waiting().find((i) => i.ref === 4)?.originalTranslation).toBe('甲乙丙');

    // A row that never stated a stable length still optimizes its whole closed text.
    e.segmentOpened({ ref: 6, side: 'translation', origin: 'c' });
    e.segmentText({ ref: 6, text: '全部の文', language: 'ja' });
    e.segmentClosed({ ref: 6, origin: 'c' });
    expect(messages()[messages().length - 1].content).toBe('<translation>全部の文</translation>');
    await fresh.runner.stop();
  });

  it('publishes Send with no held audio immediately so the next sentence is not blocked, then plays late clips', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First', 'First raw', 'o1');
    await h.model!.respond(0, 'First polished');
    expect(h.waiting()).toHaveLength(1);
    h.runner.approveSpeech('speaker', 2);
    expect(h.waiting()).toEqual([]);

    exchange(h.speakerEvents(), 10, 'Second', 'Second raw', 'o2');
    expect(h.waiting().map((i) => i.ref)).toEqual([11]);
    h.firstVoice().audio(2);
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    expect(h.playbackAudio.mock.calls[0][1]).toBe(2);
    expect(h.waiting().map((i) => i.ref)).toEqual([11]);
    await h.runner.stop();
  });

  it('marks an early-approved sentence unsent on terminal voice loss and never plays its late clips', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Lost speech', 'Raw lost', 'o1');
    const itemId = h.waiting()[0]!.id;
    await h.model!.respond(0, 'Polished lost');
    h.runner.approveSpeech('speaker', 2);
    expect(h.waiting()).toEqual([]);
    h.speakerEvents().degraded({ code: 'tts_stopped', message: 'Soniox TTS 408: stopped', reason: 'tts_408' });
    expect(h.reviewOutcome).toHaveBeenCalledWith(itemId, 'unsent');
    expect(h.waiting()).toEqual([]);
    h.firstVoice().audio(2);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    await h.runner.stop();
  });

  it('keeps a single segment loss scoped to its own ref, never revoking sibling early approvals', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', 'First raw', 'o1');
    exchange(h.speakerEvents(), 10, 'Second source', 'Second raw', 'o2');
    await h.model!.respond(0, 'First polished');
    await h.model!.respond(1, 'Second polished');
    const [firstId, secondId] = h.waiting().map((i) => i.id);
    // Unidentified segment loss revokes nothing.
    h.speakerEvents().degraded({ code: 'tts_segment_lost', message: 'segment lost without ref', reason: 'tts_408' });
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');

    h.runner.approveSpeech('speaker', 2);
    h.runner.approveSpeech('speaker', 11);
    h.speakerEvents().degraded({ code: 'tts_segment_lost', message: 'Soniox TTS 408: Request timeout', reason: 'tts_408', ref: 2 });
    // One segment's loss alone is not row completion: nothing is retired until the row's synthesis ends.
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');
    h.firstVoice().events.speechEnded?.({ ref: 2 }); // ref 2's row ended with zero synthesized clips
    expect(h.reviewOutcome).toHaveBeenCalledWith(firstId, 'unsent');
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(secondId, 'unsent');

    // The other approved sentence's audio still plays; ref 2 produced none and never blocks or plays.
    h.firstVoice().audio(11, [0, 5]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);
    await h.runner.stop();
  });

  it('retires a ready optimized sentence at row completion when its segment loss left zero audio so Send cannot approve dead audio', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Lost before send', '元の文章です', 'o1');
    await h.model!.respond(0, 'Lost polished');
    const item = h.waiting()[0]!;
    expect(item.ready).toBe(true);
    h.speakerEvents().degraded({ code: 'tts_segment_lost', message: 'Soniox TTS 408: lost', reason: 'tts_408', ref: 2 });
    expect(h.waiting()).toHaveLength(1); // stretch/segment loss alone does not skip the row yet
    h.firstVoice().events.speechEnded?.({ ref: 2 }); // whole row finished synthesis with zero clips
    expect(h.waiting()).toEqual([]);
    expect(h.reviewOutcome).toHaveBeenCalledWith(item.id, 'unsent');
    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(2, [0, 5]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    await h.runner.stop();
  });

  it('preserves later stretch audio after an earlier stretch fails for the same ref and never retires or releases early', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Multi stretch source', '複数の文章', 'o1'); // ref 2
    exchange(h.speakerEvents(), 10, 'Later sentence source', '後の文', 'o2'); // ref 11
    await h.model!.respond(0, 'Polished multi');
    await h.model!.respond(1, 'Polished later');
    h.runner.approveSpeech('speaker', 2); // early-approved ref 2

    // First stretch fails without PCM: neither retires ref 2 nor marks its synthesis complete.
    h.speakerEvents().degraded({ code: 'tts_segment_lost', message: 'stretch one failed', reason: 'tts_408', ref: 2 });
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');
    // Later approved row is still blocked (ref 2 neither finished nor skipped).
    h.runner.approveSpeech('speaker', 11);
    h.firstVoice().audio(11, [0, 5]);
    expect(h.playbackAudio).not.toHaveBeenCalled();

    // A later stretch of ref 2 succeeds: its clip plays for the early-approved row and order holds until speechEnded.
    h.firstVoice().audio(2, [0, 5]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    h.firstVoice().events.speechEnded?.({ ref: 2 });
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    await h.runner.stop();
  });

  it('releases finished rows after a fresh approval when synthesis ended while approval was stale (CR 5065985446)', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Original words', '一文目', 'o1');
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
    await h.model!.respond(0, 'Polished one');
    await h.model!.respond(1, 'Polished two');

    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(2, [0, 5]); // approved clip 1 plays, sets reviewStreaming
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    h.speakerEvents().segmentText({ ref: 1, text: 'Changed source words' }); // approval invalidated while streaming
    await flush();
    h.firstVoice().events.speechEnded?.({ ref: 2 }); // synthesis finished while approval stale -> reviewStreaming left set
    h.firstVoice().audio(11, [0, 5]);
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]); // ref 11 still blocked by stale streaming flag

    // Fresh Send on ref 2 (no retained clips): synthesisDone is true -> clears streaming, marks released, flushes ref 11.
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    await h.runner.stop();
  });

  it('completes socket-drop lostRefs while retaining held PCM and releasing later rows in order (CR 5065985448)', async () => {
    const k = setup();
    await k.runner.start();
    exchange(k.speakerEvents(), 1, 'First source', '一文目', 'o1');
    exchange(k.speakerEvents(), 10, 'Second source', '二文目', 'o2');
    await k.model!.respond(0, 'Polished one');
    await k.model!.respond(1, 'Polished two');
    k.runner.approveSpeech('speaker', 11);
    k.firstVoice().audio(11, [0, 5]); // ref 11 PCM deferred behind unapproved ref 2 (or held): neither plays yet
    k.firstVoice().audio(2, [0, 5]); // ref 2 PCM held for review

    // Socket drop reports ref 2 in lostRefs (end marker discarded): completion recorded WITHOUT discarding held PCM.
    k.speakerEvents().degraded({ code: 'tts_stopped', message: 'Soniox TTS socket_closed: closed unexpectedly', reason: 'tts_socket_closed', lostRefs: [2] });
    expect(k.waiting().map((i) => i.ref)).toContain(2);

    k.runner.approveSpeech('speaker', 2); // Send retained ref 2 PCM: plays and releases later approved ref 11 in order
    expect(k.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    expect(k.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');
    await k.runner.stop();
  });

  it('does not retire ordinary-review rows on one stretch loss before row completion (CR 5065985444)', async () => {
    const h = setup({ optimize: false, review: true });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Ordinary source', '通常の一文目', 'o1'); // ref 2 held audio review

    h.speakerEvents().degraded({ code: 'tts_segment_lost', message: 'stretch one failed', reason: 'tts', ref: 2 });
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');
    // Later stretch of the same ref synthesizes successfully: held and sendable, never discarded.
    h.firstVoice().audio(2, [0, 5]);
    expect(h.waiting().map((i) => i.ref)).toEqual([2]);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    await h.runner.stop();
  });

  it('reuses one per-leg review view per publishReview rather than rebuilding L1 ReviewView per approved ref (CP 5065981725)', async () => {
    const h = setup();
    await h.runner.start();
    const conv = h.runner.conversation.get('speaker')!;
    exchange(h.speakerEvents(), 1, 'One', '一', 'o1');
    exchange(h.speakerEvents(), 10, 'Two', '二', 'o2');
    exchange(h.speakerEvents(), 20, 'Three', '三', 'o3');
    await h.model!.respond(0, 'P1');
    await h.model!.respond(1, 'P2');
    await h.model!.respond(2, 'P3');
    for (const r of [2, 11, 21]) h.runner.approveSpeech('speaker', r); // all approved -> skipped from items by isApproved

    const spy = vi.spyOn(conv, 'snapshot');
    // A content revision triggers publishReview: its reviewRefs() filter checks isApproved for 3 approved refs.
    h.speakerEvents().segmentText({ ref: 1, text: 'One revised' });
    spy.mockClear();
    h.speakerEvents().segmentText({ ref: 10, text: 'Second revised' });
    expect(spy.mock.calls.length).toBeLessThanOrEqual(2); // cached view reused across all isApproved checks and items.map
    spy.mockRestore();
    await h.runner.stop();
  });

  it('does not discard speaker speech when the participant voice fails TTS', async () => {
    const h = setup({ legs: ['speaker', 'participant'] });
    await h.runner.start();
    expect(h.text.starts).toHaveLength(2);
    const participantEvents = h.text.starts[1]!.events;
    exchange(h.speakerEvents(), 1, 'Speaker source', 'Speaker raw', 'o1');
    await h.model!.respond(0, 'Speaker polished');
    h.runner.approveSpeech('speaker', 2);

    participantEvents.degraded({ code: 'tts_stopped', message: 'Participant TTS stopped', reason: 'tts_408' });
    participantEvents.degraded({ code: 'tts_degraded', message: 'Participant TTS degraded', terminal: true });

    h.firstVoice().audio(2, [0, 5]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    expect(h.reviewOutcome).not.toHaveBeenCalledWith(expect.any(String), 'unsent');
    await h.runner.stop();
  });

  it('remembers terminal voice unavailability before polish finishes: later optimized sentences never offer a dead Send', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Before voice gone', '音声なし', 'o1');
    await flush();
    expect(h.model!.calls).toHaveLength(1);
    h.speakerEvents().degraded({ code: 'tts_degraded', message: 'TTS unavailable, continuing without it: native TTS failed to load', terminal: true });

    await h.model!.respond(0, 'After voice gone polished');
    expect(h.waiting()).toEqual([]); // retired as unsent, never offered with Send
    expect(h.reviewOutcome).toHaveBeenCalledWith(expect.any(String), 'unsent');

    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(2, [0, 5]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    await h.runner.stop();
  });

  it('retires new optimizer results immediately when the voice is already known to be gone', async () => {
    const h = setup();
    await h.runner.start();
    h.speakerEvents().degraded({ code: 'tts_stopped', message: 'Spoken translation has stopped', terminal: true });
    exchange(h.speakerEvents(), 1, 'New after stop', '停止後', 'o1');
    await flush();
    expect(h.waiting()).toEqual([]);
    expect(h.reviewOutcome).toHaveBeenCalledWith(expect.any(String), 'unsent');
    expect(h.model!.calls).toHaveLength(0); // nothing is sent to the model for a voice that cannot speak
    await h.runner.stop();
  });

  it('keeps an early-approved row in review when its source text changes before audio arrives', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Original source words', '元の訳', 'o1');
    await h.model!.respond(0, 'Polished translation');
    h.runner.approveSpeech('speaker', 2);
    expect(h.waiting()).toEqual([]);

    h.speakerEvents().segmentText({ ref: 1, text: 'Changed source words' });
    await flush();
    expect(h.waiting().map((i) => i.ref)).toEqual([2]);
    expect(h.waiting()[0]).toMatchObject({ source: 'Changed source words', ready: true });
    await h.runner.stop();
  });

  it('plays approved optimized sentences in sentence order when TTS finishes out of order and both are sent', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');   // translation ref 2
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2'); // translation ref 11
    const indexOf = (input: string) => h.model!.calls.findIndex((c) => {
      const msgs = c.body.messages as Array<{ content: string }>;
      return msgs[msgs.length - 1]!.content.includes(`<translation>${input}</translation>`);
    });
    // Sentence 2 (ref 11) polishes and synthesizes first.
    await h.model!.respond(indexOf('二文目'), 'Polished two');
    h.firstVoice().audio(11, [0, 12]);
    // Sentence 1 (ref 2) finishes polishing, TTS still synthesizing; user Sends in order: 2 then 11.
    await h.model!.respond(indexOf('一文目'), 'Polished one');
    h.runner.approveSpeech('speaker', 2);
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio).not.toHaveBeenCalled(); // sentence 11's held audio waits for sentence 2

    h.firstVoice().audio(2, [0, 11]); // sentence 1's audio arrives late
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]); // row 2 still synthesizing: row 11 waits
    h.firstVoice().events.speechEnded?.({ ref: 2 }); // row 2's voice finished synthesis: now all of its clips precede row 11
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    expect(h.waiting()).toEqual([]);
    await h.runner.stop();
  });

  it('holds a later approved sentence behind an earlier undecided one and releases it on Skip', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
    await h.model!.respond(0, 'Polished one');
    await h.model!.respond(1, 'Polished two');
    h.firstVoice().audio(11, [0, 12]);

    // User approves sentence 2's ready item before deciding sentence 1 (ref 2 still waiting).
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio).not.toHaveBeenCalled();

    h.runner.skipSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);
    expect(h.waiting()).toEqual([]);
    await h.runner.stop();
  });

  it('never writes polished-text clip or range offsets into L1 raw translation row, while keeping PCM', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello there', 'こんにちは', 'o1');
    await h.model!.respond(0, 'Hi');
    h.speakerEvents().speechRanges({ ref: 2, ranges: [{ index: 0, range: [0, 2] }] });
    h.firstVoice().audio(2, [0, 2]);
    h.runner.approveSpeech('speaker', 2);

    const leg = h.runner.conversation.snapshot()[0]!;
    const seg = leg.segments.find((s) => s.side === 'translation' && s.ref === 2)!;
    expect(seg.text).toBe('こんにちは');
    expect(seg.speech).toHaveLength(1);
    expect(seg.speech[0]!.pcm.byteLength).toBeGreaterThan(0);
    expect(seg.speech[0]!.range).toBeUndefined();
    await h.runner.stop();
  });

  it('feeds the spoken optimized text to agent text and never lets later raw segmentText replace it', async () => {
    const agentTexts: string[] = [];
    const h = setup({
      textSession: { agentText: (text) => { agentTexts.push(text); return true; } },
    });
    h.playbackAudio.mockReturnValue(['me'] as OutletName[]);
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello', '元の訳文です', 'o1');
    await h.model!.respond(0, 'Hello world');
    h.speakerEvents().segmentText({ ref: 2, text: 'Raw changed after polish' });
    h.firstVoice().audio(2, [0, 5]);
    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(2, [6, 11]);
    expect(agentTexts).toEqual(['Hello', 'world']);
    await h.runner.stop();
  });

  it('keeps every streaming clip of an earlier row ahead of a later approved row until synthesis ends', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');   // translation ref 2
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2'); // translation ref 11
    await h.model!.respond(0, 'Polished one');
    await h.model!.respond(1, 'Polished two');

    h.firstVoice().audio(11, [0, 6]); // later row's audio already held
    h.runner.approveSpeech('speaker', 2); // early approval of row 2 (no PCM yet)
    h.runner.approveSpeech('speaker', 11); // row 11 deferred behind row 2
    expect(h.playbackAudio).not.toHaveBeenCalled();

    // Soniox-style multi-chunk row 2: two clips arrive before synthesis ends.
    h.firstVoice().audio(2, [0, 3]);
    h.firstVoice().audio(2, [3, 6]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 2]); // row 11 never interleaves

    h.firstVoice().events.speechEnded?.({ ref: 2 }); // row 2 synthesis complete -> row 11 now follows
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 2, 11]);
    await h.runner.stop();
  });

  it('keeps an invalidated early approval blocking later approved audio until re-approved or skipped', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Original words', '一文目', 'o1');
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
    await h.model!.respond(0, 'Polished one');
    await h.model!.respond(1, 'Polished two');

    h.runner.approveSpeech('speaker', 2); // early approval bound to 'Original words'
    h.speakerEvents().segmentText({ ref: 1, text: 'Changed source words' });
    await flush();
    expect(h.waiting().map((i) => i.ref).sort((a, b) => a - b)).toEqual([2, 11]); // stale early approval stays in review alongside ref 11
    expect(h.waiting().find((i) => i.ref === 2)?.source).toBe('Changed source words');

    h.firstVoice().audio(11);
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio).not.toHaveBeenCalled(); // later approved row still waits for ref 2's fresh decision

    // Fresh decision on row 2 (re-approve): later row only follows once row 2's synthesis finishes.
    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    h.firstVoice().events.speechEnded?.({ ref: 2 });
        expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    await h.runner.stop();

    // Or a fresh Skip decision also releases the later approved row.
    const k = setup();
    await k.runner.start();
    exchange(k.speakerEvents(), 1, 'Original words', '一文目', 'o1');
    exchange(k.speakerEvents(), 10, 'Second source', '二文目', 'o2');
    await k.model!.respond(0, 'Polished one');
    await k.model!.respond(1, 'Polished two');
    k.runner.approveSpeech('speaker', 2);
    k.speakerEvents().segmentText({ ref: 1, text: 'Changed source words' });
    await flush();
    k.firstVoice().audio(11);
    k.runner.approveSpeech('speaker', 11);
    expect(k.playbackAudio).not.toHaveBeenCalled();
    k.runner.skipSpeech('speaker', 2);
    expect(k.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);
    await k.runner.stop();
  });

  it('retires an early-approved row whose synthesis ends with zero audio and releases later approved rows', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Silent synthesis', '無音の文', 'o1');
    exchange(h.speakerEvents(), 10, 'Next source', '次の文', 'o2');
    await h.model!.respond(0, 'Polished silent');
    await h.model!.respond(1, 'Polished next');
    const silentId = h.waiting().find((i) => i.ref === 2)!.id;

    h.runner.approveSpeech('speaker', 2);
    h.firstVoice().audio(11);
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio).not.toHaveBeenCalled();

    // Synthesis ends with zero clips for row 2: its early approval cannot hang later approved speech forever.
    h.firstVoice().events.speechEnded?.({ ref: 2 });
    expect(h.reviewOutcome).toHaveBeenCalledWith(silentId, 'unsent');
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);

    h.firstVoice().audio(2); // any late audio for the retired row is still discarded
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);
    await h.runner.stop();
  });

  it('counts deferred optimized PCM toward the pending byte ceiling and expires oldest deferred entries with a warning', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Blocker source', '妨げる文', 'o1');  // ref 2
    exchange(h.speakerEvents(), 10, 'Old deferred', '古い延期', 'o2');   // ref 11
    exchange(h.speakerEvents(), 20, 'New deferred', '新しい延期', 'o3'); // ref 21
    await h.model!.respond(0, 'Polished blocker');
    await h.model!.respond(1, 'Polished old deferred');
    await h.model!.respond(2, 'Polished new deferred');

    // Approve all three before any PCM: ref 2 blocks 11 and 21, whose clips therefore defer.
    h.runner.approveSpeech('speaker', 2);
    h.runner.approveSpeech('speaker', 11);
    h.runner.approveSpeech('speaker', 21);

    const half = new Int16Array(MAX_PENDING_REVIEW_BYTES / 4 + 16);
    h.firstVoice().events.audio({ pcm: half, ref: 11 }); // >32 MiB deferred under ref 11
    h.firstVoice().events.audio({ pcm: half, ref: 11 }); // combined > MAX -> ref 11's deferred PCM expires
    expect(h.runner.conversation.get('speaker')!.snapshot().notices).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'review_audio_expired' }),
    ]);
    // Oldest deferred ref 11 expired and is marked skipped, never sendable or playable later.
    expect(h.waiting().map((i) => i.ref)).not.toContain(11);
    h.runner.approveSpeech('speaker', 11);
    h.firstVoice().events.audio({ pcm: new Int16Array(240), ref: 21 }); // later approved ref 21's clip also deferred behind ref 2
    expect(h.playbackAudio).not.toHaveBeenCalled();
    h.runner.skipSpeech('speaker', 2); // release remaining approved deferred audio (ref 21 only)
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([21]);
    await h.runner.stop();
  });

  it('keeps already-synthesized held optimized audio approvable after terminal voice loss', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Already spoken text', 'すでに音声あり', 'o1');
    await h.model!.respond(0, 'Polished held audio');
    h.firstVoice().audio(2, [0, 6]); // held PCM for ref 2, waiting for Send
    expect(h.waiting()).toHaveLength(1);

    h.speakerEvents().degraded({ code: 'tts_degraded', message: 'TTS permanently gone', terminal: true });
    const item = h.waiting().find((i) => i.ref === 2);
    expect(item).toBeDefined();
    expect(item!.ready).toBe(true); // NOT stuck at ready:false behind a dead Send

    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);

    // A later sentence that never synthesized still never offers a dead Send.
    exchange(h.speakerEvents(), 10, 'Unsynthesizable', '合成不可', 'o2');
    await flush();
    expect(h.model!.calls).toHaveLength(1); // only the first sentence was ever sent to the model
    expect(h.waiting().map((i) => i.ref)).not.toContain(11);
    await h.runner.stop();
  });

  it('merges existing deferred clips with new clips when a corrected sentence is approved again', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Blocker source', '最初の文', 'o1'); // ref 2
    exchange(h.speakerEvents(), 10, 'Second words', '二番目の文', 'o2');  // ref 11
    await h.model!.respond(0, 'Polished one');
    await h.model!.respond(1, 'Polished two');

    // Ref 11 approved while ref 2 undecided -> ref 11's first clip sits in reviewDeferred.
    h.firstVoice().audio(11, [0, 3]);
    h.runner.approveSpeech('speaker', 11);
    expect(h.playbackAudio).not.toHaveBeenCalled();

    // Source correction invalidates the approval; another clip arrives for ref 11.
    h.speakerEvents().segmentText({ ref: 10, text: 'Corrected second words' });
    await flush();
    h.firstVoice().audio(11, [3, 6]);

    // Re-approve ref 11 (still behind undecided ref 2 -> re-deferred), then Skip ref 2.
    h.runner.approveSpeech('speaker', 11);
    h.runner.skipSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11, 11]); // neither clip lost
    await h.runner.stop();
  });

  it('preserves synthesized clips in reviewDeferred on terminal loss and releases them once the failed earlier row retires', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Failing first row', '失敗する一文', 'o1'); // ref 2
    exchange(h.speakerEvents(), 10, 'Synthesized second', '合成済み二文', 'o2'); // ref 11
    await h.model!.respond(0, 'Polished first');
    await h.model!.respond(1, 'Polished second');
    const firstId = h.waiting().find((i) => i.ref === 2)!.id;

    h.firstVoice().audio(11); // ref 11's synthesized PCM ready
    h.runner.approveSpeech('speaker', 2); // ref 2 early-approved with no PCM
    h.runner.approveSpeech('speaker', 11); // ref 11 approved with PCM in reviewDeferred
    expect(h.playbackAudio).not.toHaveBeenCalled();

    h.speakerEvents().degraded({ code: 'tts_stopped', message: 'Voice stopped permanently', terminal: true });
    expect(h.reviewOutcome).toHaveBeenCalledWith(firstId, 'unsent');
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]); // ref 11 PCM survived and played
    await h.runner.stop();
  });

  it('treats nonterminal tts_stopped as recoverable: retires only lost in-flight refs and later optimized rows still synthesize and play', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Lost in socket drop', '切断で消失', 'o1'); // ref 2
    exchange(h.speakerEvents(), 10, 'Surviving second', '残る二文', 'o2');     // ref 11
    await h.model!.respond(0, 'Polished lost');
    await h.model!.respond(1, 'Polished survivor');
    const lostId = h.waiting().find((i) => i.ref === 2)!.id;

    h.runner.approveSpeech('speaker', 2); // early approval with no PCM
    h.speakerEvents().degraded({ code: 'tts_stopped', message: 'Soniox TTS socket_closed: closed unexpectedly', reason: 'tts_socket_closed', lostRefs: [2] });
    expect(h.reviewOutcome).toHaveBeenCalledWith(lostId, 'unsent');
    expect(h.waiting().map((i) => i.ref)).toEqual([11]); // ref 11 not in lostRefs survives ready

    // Next sentence reaches TTS normally (voice never added to terminalTtsVoices) and its audio can be sent.
    exchange(h.speakerEvents(), 20, 'After reconnect', '再接続後', 'o3'); // ref 21
    await h.model!.respond(2, 'Polished after reconnect');
    expect(h.voiceSpeaks().map((c) => c[2])).toContain(21);
    h.runner.skipSpeech('speaker', 11);
    h.runner.approveSpeech('speaker', 21);
    h.firstVoice().audio(21);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([21]);
    await h.runner.stop();
  });
});

function modelTarget(transport: TextModelTransport): TextModelOptimizeTarget {
  return { service: 'openai', model: 'gpt-test', apiKey: 'sk-test', reasoning: 'lowest', maxTokens: 1024, transport };
}

describe('runner — polish without review', () => {
  const indexOf = (h: ReturnType<typeof setup>, input: string) => h.model!.calls.findIndex((c) => {
    const msgs = c.body.messages as Array<{ content: string }>;
    return msgs[msgs.length - 1]!.content.includes(`<translation>${input}</translation>`);
  });
  const played = (h: ReturnType<typeof setup>) => h.playbackAudio.mock.calls.map((c) => c[1]);
  const spoken = (h: ReturnType<typeof setup>) => h.voiceSpeaks().map((c) => c[3]);

  it('speaks the polished text as soon as it is synthesized, with no Send and nothing of review shown', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello world.', 'もとの訳です。', 'o1');
    expect(h.model!.calls).toHaveLength(1);
    expect(h.voiceSpeaks()).toEqual([]);

    await h.model!.respond(0, '自然な訳文です。');
    expect(h.voiceSpeaks()[0]).toEqual(['voice.speak', 'speaker', 2, '自然な訳文です。', [0, '自然な訳文です。'.length], 'ja', undefined]);
    h.firstVoice().audio(2, [0, 4]);
    expect(played(h)).toEqual([2]);
    h.firstVoice().audio(2, [4, 8]);
    h.firstVoice().events.speechEnded?.({ ref: 2 });
    expect(played(h)).toEqual([2, 2]);
    h.clock.advance(2000);
    await h.runner.stop();

    expect(h.reviewUpdate).not.toHaveBeenCalled();
    expect(h.waiting()).toEqual([]);
    // Rows keep no Sent / Played mark, as without polish.
    expect(h.reviewOutcome).not.toHaveBeenCalled();
  });

  it('hands sentences to the voice in sentence order when a later one is polished first', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');   // ref 2
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2'); // ref 11
    await h.model!.respond(indexOf(h, '二文目'), 'Polished two');
    expect(h.voiceSpeaks()).toEqual([]);
    await h.model!.respond(indexOf(h, '一文目'), 'Polished one');
    expect(spoken(h)).toEqual(['Polished one', 'Polished two']);
    h.firstVoice().audio(2);
    h.firstVoice().audio(11);
    expect(played(h)).toEqual([2, 11]);
    await h.runner.stop();
  });

  for (const how of ['error', 'timeout'] as const) {
    it(`speaks the original translation when polishing fails (${how}), and the next sentence follows it`, async () => {
      const h = setup({ review: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');
      exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
      await h.model!.respond(indexOf(h, '二文目'), 'Polished two');
      expect(h.voiceSpeaks()).toEqual([]);
      if (how === 'error') await h.model!.status(indexOf(h, '一文目'), 503);
      else {
        h.clock.advance(5000);
        await flush();
      }
      expect(spoken(h)).toEqual(['一文目', 'Polished two']);
      await h.runner.stop();
    });
  }

  it('marks no row when a sentence ends without any speech', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Silent', '無音', 'o1');
    exchange(h.speakerEvents(), 10, 'Next', '次', 'o2');
    await h.model!.respond(0, 'Polished silent');
    await h.model!.respond(1, 'Polished next');
    h.firstVoice().events.speechEnded?.({ ref: 2 });
    h.firstVoice().audio(11);
    h.firstVoice().events.speechEnded?.({ ref: 11 });
    expect(played(h)).toEqual([11]);
    await h.runner.stop();
    expect(h.reviewOutcome).not.toHaveBeenCalled();
    expect(h.reviewUpdate).not.toHaveBeenCalled();
  });

  it('Clear drops sentences being polished or still translated, and later ones are spoken as usual', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    const events = h.speakerEvents();
    exchange(events, 1, 'Polishing', '研磨中', 'o1');
    // A translation still open at Clear: once it closes, it is neither polished nor spoken.
    events.segmentOpened({ ref: 3, side: 'source', origin: 'o2' });
    events.segmentText({ ref: 3, text: 'Still translating' });
    events.segmentClosed({ ref: 3, origin: 'o2' });
    events.segmentOpened({ ref: 4, side: 'translation', origin: 'o2' });
    events.segmentText({ ref: 4, text: '翻訳中' });
    h.runner.clear();
    expect(h.model!.calls[0].signal.aborted).toBe(true);
    events.segmentClosed({ ref: 4, origin: 'o2' });
    await h.model!.respond(0, 'Stale');
    expect(h.model!.calls).toHaveLength(1);
    expect(h.voiceSpeaks()).toEqual([]);

    // The dropped sentences hold nothing back.
    exchange(events, 10, 'After clear', 'クリア後', 'o3');
    await h.model!.respond(1, 'Polished after clear');
    expect(spoken(h)).toEqual(['Polished after clear']);
    h.firstVoice().audio(11);
    expect(played(h)).toEqual([11]);
    expect(h.reviewUpdate).not.toHaveBeenCalled();
    await h.runner.stop();
  });

  for (const how of ['clear', 'stop'] as const) {
    it(`${how} also drops a sentence polished early that waited for the one before it`, async () => {
      const h = setup({ review: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');
      exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
      await h.model!.respond(indexOf(h, '二文目'), 'Polished two');
      expect(h.voiceSpeaks()).toEqual([]);
      const stopping = how === 'clear' ? (h.runner.clear(), undefined) : h.runner.stop();
      await h.model!.respond(indexOf(h, '一文目'), 'Polished one');
      await stopping;
      expect(h.voiceSpeaks()).toEqual([]);
      if (how === 'clear') await h.runner.stop();
    });
  }

  it('plays speech that no sentence owns at once, with no review notice', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    h.firstVoice().events.audio({ pcm: new Int16Array(240).fill(1000) });
    expect(h.playbackAudio).toHaveBeenCalledTimes(1);
    h.clock.advance(10_000);
    expect(h.runner.conversation.get('speaker')!.snapshot().notices).toEqual([]);
    await h.runner.stop();
  });

  it('at Stop keeps late speech of a spoken sentence for replay, and asks nothing more for one still polished', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Raw sent', 'o1');
    exchange(h.speakerEvents(), 3, 'Two', 'Raw polishing', 'o2');
    await h.model!.respond(0, 'Polished sent');
    h.firstVoice().audio(2, [0, 4]);
    expect(played(h)).toEqual([2]);
    const stopping = h.runner.stop();
    h.firstVoice().audio(2, [4, 13]);
    await stopping;
    expect(h.model!.calls[1].signal.aborted).toBe(true);
    expect(spoken(h)).toEqual(['Polished sent']);
    const speechOf = (ref: number) => h.runner.conversation.snapshot()[0]!.segments.find((s) => s.side === 'translation' && s.ref === ref)!.speech;
    expect(speechOf(2)).toHaveLength(2);
    expect(speechOf(2).every((entry) => entry.pcm.byteLength > 0 && entry.range === undefined)).toBe(true);
    expect(h.reviewOutcome).not.toHaveBeenCalled();
  });

  it('a terminal voice loss marks no row and asks the model nothing more', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', '一', 'o1');
    h.firstVoice().events.degraded({ code: 'tts_failed', message: 'voice gone', terminal: true });
    exchange(h.speakerEvents(), 3, 'Two', '二', 'o2');
    expect(h.model!.calls).toHaveLength(1);
    await h.model!.respond(0, 'Polished one');
    await h.runner.stop();
    expect(h.reviewOutcome).not.toHaveBeenCalled();
    expect(h.reviewUpdate).not.toHaveBeenCalled();
  });
});
