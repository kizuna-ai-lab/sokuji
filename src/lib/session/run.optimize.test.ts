// src/lib/session/run.optimize.test.ts
//
// End-to-end over the runner and the composite wiring: polish is the step after translation. A closed translation's
// row says it polishes, then takes the polished words (keeping what it had in `polishedFrom`) and closes; only then is
// it spoken. Review before speaking, when on, works on that row exactly as without polish. Every failure, Clear and
// Stop rule of `optimizeSpeech` holds against the real run.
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

function modelTarget(transport: TextModelTransport): TextModelOptimizeTarget {
  return { service: 'openai', model: 'gpt-test', apiKey: 'sk-test', reasoning: 'lowest', maxTokens: 1024, transport };
}

/** The speaker's translation segment for a ref, as L1 has it. */
function segment(h: ReturnType<typeof setup>, ref: number) {
  return h.runner.conversation.get('speaker')!.snapshot().segments.find((s) => s.side === 'translation' && s.ref === ref);
}

function exchange(events: AdapterEvents, ref: number, source: string, translation: string, origin: string): void {
  events.segmentOpened({ ref, side: 'source', origin });
  events.segmentText({ ref, text: source });
  events.segmentClosed({ ref, origin });
  events.segmentOpened({ ref: ref + 1, side: 'translation', origin });
  events.segmentText({ ref: ref + 1, text: translation });
  events.segmentClosed({ ref: ref + 1, origin });
}

describe('runner — polish, the step after translation', () => {
  it('shows the row polishing, then gives it the polished words with the original kept, closes it, and only then speaks it', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello world.', 'もとの訳です。', 'o1');

    expect(segment(h, 2)).toMatchObject({ text: 'もとの訳です。', polishing: true, final: false });
    expect(segment(h, 2)!.polishedFrom).toBeUndefined();
    expect(h.voiceSpeaks()).toEqual([]);
    expect(h.model!.calls).toHaveLength(1);
    const messages = h.model!.calls[0].body.messages as Array<{ content: string }>;
    expect(messages[0].content).toContain(DEFAULT_OPTIMIZE_INSTRUCTION);
    expect(messages[messages.length - 1].content).toBe('<heard>Hello world.</heard>\n<translation>もとの訳です。</translation>');

    await h.model!.respond(0, '自然な訳文です。');
    expect(segment(h, 2)).toMatchObject({ text: '自然な訳文です。', polishedFrom: 'もとの訳です。', final: true });
    expect(segment(h, 2)!.polishing).toBeUndefined();
    expect(h.voiceSpeaks()).toEqual([['voice.speak', 'speaker', 2, '自然な訳文です。', [0, '自然な訳文です。'.length], 'ja', undefined]]);
    h.firstVoice().audio(2, [0, 4]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    await h.runner.stop();
    expect(h.reviewUpdate).not.toHaveBeenCalled();
    expect(h.reviewOutcome).not.toHaveBeenCalled();
  });

  it('with review before speaking on, holds the polished speech as review always does: offered once synthesized, with the polished words', async () => {
    const h = setup({ review: true });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello world.', 'もとの訳です。', 'o1');
    // Nothing is offered while it polishes: there is no speech yet.
    expect(h.waiting()).toEqual([]);
    h.runner.approveSpeech('speaker', 2);
    await h.model!.respond(0, '自然な訳文です。');
    expect(h.waiting()).toEqual([]);
    h.firstVoice().audio(2, [0, 4]);
    expect(h.playbackAudio).not.toHaveBeenCalled();
    expect(h.waiting()).toEqual([{ leg: 'speaker', ref: 2, id: expect.any(String), source: 'Hello world.', translation: '自然な訳文です。', ready: true }]);
    h.runner.approveSpeech('speaker', 2);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    expect(h.waiting()).toEqual([]);

    // Skip works as ever, and the next sentence still polishes.
    exchange(h.speakerEvents(), 10, 'Next.', '次の訳。', 'o2');
    await h.model!.respond(1, '次の磨いた訳。');
    h.firstVoice().audio(11);
    h.runner.skipSpeech('speaker', 11);
    h.firstVoice().audio(11);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    expect(segment(h, 11)).toMatchObject({ text: '次の磨いた訳。', polishedFrom: '次の訳。' });
    await h.runner.stop();
  });

  it('reuses a configured prompt override and session word list in the polish request', async () => {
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

  for (const how of ['unchanged', 'error', 'timeout'] as const) {
    it(`keeps the translation as it came, with no original kept, when polish ${how === 'unchanged' ? 'changes nothing' : how === 'error' ? 'fails' : 'runs out of time'}, and speaks it`, async () => {
      const h = setup({ review: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', 'そのままの訳。', 'o1');
      if (how === 'unchanged') await h.model!.respond(0, 'そのままの訳。');
      else if (how === 'error') await h.model!.status(0, 503);
      else {
        h.clock.advance(5000);
        await flush();
        expect(h.model!.calls[0].signal.aborted).toBe(true);
      }
      const seg = segment(h, 2)!;
      expect(seg).toMatchObject({ text: 'そのままの訳。', final: true });
      expect(seg.polishing).toBeUndefined();
      expect(seg.polishedFrom).toBeUndefined();
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['そのままの訳。']);
      await h.runner.stop();
    });
  }

  it('hands sentences to the voice in sentence order when a later one is polished first; each row closes when its own polish ends', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');   // ref 2
    exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2'); // ref 11
    await h.model!.respond(1, 'Polished two');
    expect(segment(h, 11)).toMatchObject({ text: 'Polished two', final: true });
    expect(segment(h, 2)).toMatchObject({ polishing: true, final: false });
    expect(h.voiceSpeaks()).toEqual([]);
    await h.model!.respond(0, 'Polished one');
    expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['Polished one', 'Polished two']);
    h.firstVoice().audio(2);
    h.firstVoice().audio(11);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2, 11]);
    await h.runner.stop();
  });

  it('Clear drops sentences being polished or still translated: an emptied row stays empty, and later ones polish as usual', async () => {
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
    for (const ref of [2, 4]) {
      const seg = segment(h, ref);
      if (seg) {
        expect(seg.text).toBe('');
        expect(seg.polishing).toBeUndefined();
        expect(seg.polishedFrom).toBeUndefined();
      }
    }

    // The dropped sentences hold nothing back.
    exchange(events, 10, 'After clear', 'クリア後', 'o3');
    await h.model!.respond(1, 'Polished after clear');
    expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['Polished after clear']);
    expect(segment(h, 11)).toMatchObject({ text: 'Polished after clear', polishedFrom: 'クリア後' });
    h.firstVoice().audio(11);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([11]);
    await h.runner.stop();
  });

  for (const how of ['stop', 'abandon'] as const) {
    it(`${how} during polish aborts the request, closes the row as it came and speaks nothing of it`, async () => {
      const h = setup({ review: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', '止める訳。', 'o1');
      if (how === 'stop') await h.runner.stop();
      else h.runner.abandon();
      expect(h.model!.calls[0].signal.aborted).toBe(true);
      await h.model!.respond(0, 'After stop');
      expect(h.voiceSpeaks()).toEqual([]);
      expect(h.playbackAudio).not.toHaveBeenCalled();
      const seg = segment(h, 2)!;
      expect(seg).toMatchObject({ text: '止める訳。', final: true });
      expect(seg.polishing).toBeUndefined();
      expect(seg.polishedFrom).toBeUndefined();
    });
  }

  for (const how of ['clear', 'stop'] as const) {
    it(`${how} also drops a sentence polished early that waited for the one before it`, async () => {
      const h = setup({ review: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'First source', '一文目', 'o1');
      exchange(h.speakerEvents(), 10, 'Second source', '二文目', 'o2');
      await h.model!.respond(1, 'Polished two');
      expect(h.voiceSpeaks()).toEqual([]);
      const stopping = how === 'clear' ? (h.runner.clear(), undefined) : h.runner.stop();
      await h.model!.respond(0, 'Polished one');
      await stopping;
      expect(h.voiceSpeaks()).toEqual([]);
      if (how === 'clear') await h.runner.stop();
    });
  }

  it('three-stage ASR -> translation -> TTS (`separatePlan`) also polishes before speaking', async () => {
    const h = setup({ planKind: 'separate', review: false });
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
    expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['磨いた訳。']);
    const seg = h.runner.conversation.get('speaker')!.snapshot().segments.find((s) => s.side === 'translation')!;
    expect(seg).toMatchObject({ text: '磨いた訳。', polishedFrom: '原稿の訳。', final: true });
    await h.runner.stop();
  });

  it('bypasses cleanly when polish is off or no text model is configured', async () => {
    // Off: spoken as translated, no model asked, no polish on the row.
    {
      const h = setup({ review: false, optimize: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', '直接話す。', 'o1');
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['直接話す。']);
      expect(h.model!.calls).toEqual([]);
      expect(segment(h, 2)!.polishing).toBeUndefined();
      h.firstVoice().audio(2);
      expect(h.playbackAudio).toHaveBeenCalledTimes(1);
      await h.runner.stop();
    }
    // No text model configured (`optimizeModel` absent): the same.
    {
      const h = setup({ review: true, optimize: true, withTarget: false });
      await h.runner.start();
      exchange(h.speakerEvents(), 1, 'Source', 'フォールバック不要。', 'o1');
      expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['フォールバック不要。']);
      expect(segment(h, 2)!.polishing).toBeUndefined();
      h.firstVoice().audio(2);
      expect(h.waiting()[0]).toMatchObject({ translation: 'フォールバック不要。', ready: true });
      h.runner.approveSpeech('speaker', 2);
      expect(h.playbackAudio).toHaveBeenCalledTimes(1);
      await h.runner.stop();
    }
  });

  for (const planKind of ['textAndSpeech', 'separate'] as const) {
    it(`polishes the row in text only too, and speaks nothing (${planKind})`, async () => {
      const h = setup({ planKind, review: true, textOnly: true });
      await h.runner.start();
      if (planKind === 'separate') {
        const t = h.translation.sessions[0].events;
        h.speakerEvents().segmentOpened({ ref: 1, side: 'source', origin: 'u1' });
        h.speakerEvents().segmentText({ ref: 1, text: 'Source' });
        h.speakerEvents().segmentClosed({ ref: 1, origin: 'u1' });
        t.translationOpened({ ref: 1, origin: 'u1' });
        t.translationText({ ref: 1, text: '字幕だけ。', stableLen: 5 });
        t.translationClosed({ ref: 1 });
      } else exchange(h.speakerEvents(), 1, 'Source', '字幕だけ。', 'o1');
      expect(segment(h, 2)).toMatchObject({ text: '字幕だけ。', polishing: true, final: false });
      await h.model!.respond(0, '磨いた字幕。');
      expect(segment(h, 2)).toMatchObject({ text: '磨いた字幕。', polishedFrom: '字幕だけ。', final: true });
      expect(h.voiceSpeaks()).toEqual([]);
      expect(h.waiting()).toEqual([]);
      await h.runner.stop();
    });
  }

  it('an end-to-end direct-audio leg (one unit that speaks itself) is never polished and still reviews normally', async () => {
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

  it('polishes only up to the last stable length: the rest of the row stays as it came and is not read', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    const e = h.speakerEvents();
    e.segmentOpened({ ref: 1, side: 'source', origin: 'a' });
    e.segmentText({ ref: 1, text: 'Half' });
    e.segmentClosed({ ref: 1, origin: 'a' });
    e.segmentOpened({ ref: 2, side: 'translation', origin: 'a' });
    e.segmentText({ ref: 2, text: '半分の', stableLen: 1, language: 'ja' });
    e.segmentClosed({ ref: 2, origin: 'a' });
    const lastMessage = () => {
      const msgs = h.model!.calls[h.model!.calls.length - 1].body.messages as Array<{ content: string }>;
      return msgs[msgs.length - 1].content;
    };
    expect(lastMessage()).toBe('<heard>Half</heard>\n<translation>半</translation>');
    await h.model!.respond(0, '磨いた半');
    expect(h.voiceSpeaks()[0]).toEqual(['voice.speak', 'speaker', 2, '磨いた半', [0, 4], 'ja', undefined]);
    expect(segment(h, 2)).toMatchObject({ text: '磨いた半分の', polishedFrom: '半分の' });

    // On a timeout, only the stable start is read, and the row keeps its words.
    e.segmentOpened({ ref: 4, side: 'translation', origin: 'b' });
    e.segmentText({ ref: 4, text: '甲乙丙', stableLen: 1, language: 'ja' });
    e.segmentClosed({ ref: 4, origin: 'b' });
    h.clock.advance(5000);
    await flush();
    expect(h.voiceSpeaks()[1]).toEqual(['voice.speak', 'speaker', 4, '甲', [0, 1], 'ja', undefined]);
    expect(segment(h, 4)).toMatchObject({ text: '甲乙丙', final: true });
    expect(segment(h, 4)!.polishedFrom).toBeUndefined();

    // A row that never stated a stable length polishes its whole closed text.
    e.segmentOpened({ ref: 6, side: 'translation', origin: 'c' });
    e.segmentText({ ref: 6, text: '全部の文', language: 'ja' });
    e.segmentClosed({ ref: 6, origin: 'c' });
    expect(lastMessage()).toBe('<translation>全部の文</translation>');
    await h.runner.stop();
  });

  it('keeps the speech ranges of the polished words on the row, which has those words', async () => {
    const h = setup();
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello there', 'こんにちは', 'o1');
    await h.model!.respond(0, 'Hi');
    h.firstVoice().audio(2, [0, 2]);
    h.runner.approveSpeech('speaker', 2);
    const seg = segment(h, 2)!;
    expect(seg.text).toBe('Hi');
    expect(seg.speech).toHaveLength(1);
    expect(seg.speech[0]!.pcm.byteLength).toBeGreaterThan(0);
    expect(seg.speech[0]!.range).toEqual([0, 2]);
    await h.runner.stop();
  });

  it('keeps words that come after a sentence closed: in the conversation, and read', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello', 'Raw', 'o1');
    await h.model!.respond(0, 'Polished');
    h.speakerEvents().lateSpeech!({ ref: 2, text: ' more', span: [3, 8], language: 'ja' });
    h.speakerEvents().segmentText({ ref: 2, text: 'Raw more', stableLen: 8 });
    expect(segment(h, 2)).toMatchObject({ text: 'Polished more', polishedFrom: 'Raw more', final: true });
    expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['Polished', ' more']);
    await h.runner.stop();
  });

  it('feeds the polished words to agent text, and the text unit\'s later words for the row change nothing', async () => {
    const agentTexts: string[] = [];
    const h = setup({
      review: false,
      textSession: { agentText: (text) => { agentTexts.push(text); return true; } },
    });
    h.playbackAudio.mockReturnValue(['me'] as OutletName[]);
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'Hello', '元の訳文です', 'o1');
    await h.model!.respond(0, 'Hello world');
    h.speakerEvents().segmentText({ ref: 2, text: 'Raw changed after polish' });
    expect(segment(h, 2)!.text).toBe('Hello world');
    h.firstVoice().audio(2, [0, 5]);
    h.firstVoice().audio(2, [6, 11]);
    expect(agentTexts).toEqual(['Hello', 'world']);
    await h.runner.stop();
  });

  it('at Stop keeps late speech of a spoken sentence for replay, and asks nothing more for one still polished', async () => {
    const h = setup({ review: false });
    await h.runner.start();
    exchange(h.speakerEvents(), 1, 'One', 'Raw sent', 'o1');
    exchange(h.speakerEvents(), 3, 'Two', 'Raw polishing', 'o2');
    await h.model!.respond(0, 'Polished sent');
    h.firstVoice().audio(2, [0, 4]);
    expect(h.playbackAudio.mock.calls.map((c) => c[1])).toEqual([2]);
    const stopping = h.runner.stop();
    h.firstVoice().audio(2, [4, 13]);
    await stopping;
    expect(h.model!.calls[1].signal.aborted).toBe(true);
    expect(h.voiceSpeaks().map((c) => c[3])).toEqual(['Polished sent']);
    expect(segment(h, 2)!.speech.length).toBeGreaterThan(0);
    expect(segment(h, 4)).toMatchObject({ text: 'Raw polishing', final: true });
    expect(h.reviewOutcome).not.toHaveBeenCalled();
  });
});
