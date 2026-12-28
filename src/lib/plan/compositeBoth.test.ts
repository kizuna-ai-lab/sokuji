// src/lib/plan/compositeBoth.test.ts
import { describe, expect, it } from 'vitest';
import { AdapterStartError, LegStartError } from '../contract/adapter';
import type { AdapterEvents, SessionContext } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { checkConformance, recordConformance } from '../contract/conformance';
import type { LegName } from '../conversation/types';
import { startCompositeBoth } from './compositeBoth';
import { SpeechOptimizer } from '../textModel/optimize';
import type { TextModelTransport } from '../textModel/client';
import { stubSpeechUnit, stubStartBoth, stubTextUnit, textAndSpeechPlan, type StubCalls } from './testing';
import type { PlanRequest } from './compositeLeg';
import type { PlannedUnit } from './types';

const LEGS: readonly LegName[] = ['speaker', 'participant'];
/** The speaker hears English and is answered in Japanese; the participant the other way round. */
const CONTEXTS: Record<LegName, SessionContext> = {
  speaker: { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' },
  participant: { direction: { source: 'ja', target: 'en' }, speech: true, turns: 'auto' },
};
const named = (calls: StubCalls) => calls.map((c) => c[0]);
const only = (calls: StubCalls, ...what: string[]) => calls.filter((c) => what.includes(c[0] as string));

interface Options {
  shared?: boolean;
  /** The legs that speak; both by default. */
  speaks?: readonly LegName[];
  voice?: Parameters<typeof stubSpeechUnit>[1];
  fails?: unknown;
  /** What a leg's text session says while the legs start. */
  during?: (events: Record<LegName, AdapterEvents>) => void;
  speechOptimizer?: SpeechOptimizer;
}

/** Both legs over a stub text provider that starts both and a stub speech unit, started. */
async function both(o: Options = {}) {
  const calls: StubCalls = [];
  const text = stubStartBoth(calls, { shared: o.shared ?? true, fails: o.fails, during: o.during });
  const textUnit = stubTextUnit(calls, { provider: { session: { startBoth: text.startBoth } } });
  const voice = stubSpeechUnit(calls, { answers: true, ...o.voice });
  const plan = textAndSpeechPlan(textUnit.planned, voice.planned);
  const clock = createVirtualClock(0);
  const signal = new AbortController().signal;
  const rec = { speaker: recordConformance(), participant: recordConformance() };
  const contexts = Object.fromEntries(LEGS.map((leg) => [leg, { ...CONTEXTS[leg], speech: (o.speaks ?? LEGS).includes(leg) }])) as Record<LegName, SessionContext>;
  const request = (leg: LegName): PlanRequest => ({
    context: contexts[leg],
    config: new Map<PlannedUnit, unknown>([[textUnit.planned, { unit: 'text', leg }], [voice.planned, { unit: 'voice', leg }]]),
    credentials: (unit) => ({ key: unit === textUnit.planned ? 'text' : 'voice', leg }),
    clock,
    signal,
    ...(o.speechOptimizer ? { speechOptimizer: o.speechOptimizer } : {}),
  });
  const requests = { speaker: request('speaker'), participant: request('participant') };
  const starting = startCompositeBoth(plan, requests, { speaker: rec.speaker.events, participant: rec.participant.events });
  const failure = await starting.then(() => null, (error: unknown) => error);
  const sessions = failure === null ? await starting : null;
  const emit = (leg: LegName): AdapterEvents => text.started[0].events[leg];
  const voiceOf = (leg: LegName) => voice.voices.find((v) => v.request.leg === leg);
  const of = (leg: LegName, kind: string) => rec[leg].log.filter((e) => e.kind === kind).map((e) => e.payload as Record<string, unknown>);
  return { calls, text, voice, plan, requests, contexts, rec, sessions: sessions!, failure, emit, voiceOf, of };
}

/** A translation segment said whole and closed. */
function translate(events: AdapterEvents, ref: number, text: string, language?: string) {
  events.segmentOpened({ ref, side: 'translation' });
  events.segmentText({ ref, text, stableLen: text.length, ...(language ? { language } : {}) });
  events.segmentClosed({ ref });
}

describe('startCompositeBoth: what can start', () => {
  it('rejects with plan_unsupported when the text provider cannot start both legs', async () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const request = { context: CONTEXTS.speaker, config: new Map(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal };
    const rec = recordConformance();
    const starting = startCompositeBoth(textAndSpeechPlan(text.planned, voice.planned), { speaker: request, participant: request }, { speaker: rec.events, participant: rec.events });
    await expect(starting).rejects.toBeInstanceOf(AdapterStartError);
    await expect(starting).rejects.toMatchObject({ code: 'plan_unsupported' });
    expect(calls).toEqual([]);
  });

  it('rejects with plan_unsupported for a plan that is not a text unit and a speech unit', async () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls, { provider: { session: { startBoth: stubStartBoth(calls).startBoth } } });
    const plan = { units: [text.planned], byStage: { transcription: text.planned, translation: text.planned, speech: text.planned } };
    const request = { context: CONTEXTS.speaker, config: new Map(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal };
    const rec = recordConformance();
    await expect(startCompositeBoth(plan, { speaker: request, participant: request }, { speaker: rec.events, participant: rec.events })).rejects.toMatchObject({ code: 'plan_unsupported' });
    expect(calls).toEqual([]);
  });
});

describe('startCompositeBoth: start and stop', () => {
  it("starts the text provider's both legs once, each on its own config and credentials and a context that does not speak", async () => {
    const h = await both();
    expect(only(h.calls, 'text.startBoth')).toHaveLength(1);
    const { requests } = h.text.started[0];
    for (const leg of LEGS) {
      expect(requests[leg]).toMatchObject({
        context: { ...CONTEXTS[leg], speech: false }, config: { unit: 'text', leg }, credentials: { key: 'text', leg }, clock: h.requests[leg].clock, signal: h.requests[leg].signal,
      });
    }
  });

  it('starts one speech session per speaking leg, opened and not awaited, each on its own config, credentials and context', async () => {
    const h = await both();
    expect(named(h.calls)).toEqual(['text.startBoth', 'voice.start', 'voice.open', 'voice.start', 'voice.open']);
    for (const leg of LEGS) {
      expect(h.voiceOf(leg)!.request).toMatchObject({ leg, context: CONTEXTS[leg], config: { unit: 'voice', leg }, credentials: { key: 'voice', leg } });
    }
  });

  it('starts no speech session for a leg that does not speak', async () => {
    const h = await both({ speaks: ['speaker'] });
    expect(h.voice.voices.map((v) => v.request.leg)).toEqual(['speaker']);
  });

  it.each([
    ['failed', (e: AdapterEvents) => e.failed({ message: 'gone' })],
    ['closed', (e: AdapterEvents) => e.closed({ reason: 'server' })],
  ] as const)("starts no voice for a leg whose text session %s while the legs were starting; the other leg's voice still starts", async (kind, end) => {
    for (const shared of [true, false]) {
      const h = await both({ shared, during: (events) => end(events.speaker) });
      expect(named(h.calls)).toEqual(['text.startBoth', 'voice.start', 'voice.open']);
      expect(h.voice.voices.map((v) => v.request.leg)).toEqual(['participant']);
      expect(h.rec.speaker.log.map((e) => e.kind)).toEqual([kind]);
      translate(h.emit('participant'), 2, 'Good morning.');
      expect(h.of('participant', 'audio')).toHaveLength(1);
      await h.sessions.participant.stop();
      expect(only(h.calls, 'voice.close')).toEqual([['voice.close', 'participant']]);
    }
  });

  it('gives both voices one count of audio entries when the legs share a connection, and each its own when they do not', async () => {
    const shared = await both({ shared: true });
    expect(shared.voiceOf('speaker')!.request.counts).toBe(shared.voiceOf('participant')!.request.counts);
    const split = await both({ shared: false });
    expect(split.voiceOf('speaker')!.request.counts).not.toBe(split.voiceOf('participant')!.request.counts);
  });

  it("rejects with the text provider's own error, starting no voice", async () => {
    const error = new LegStartError('speaker', new AdapterStartError('No such key.', 'invalid_key'));
    const h = await both({ fails: error });
    expect(h.failure).toBe(error);
    expect(named(h.calls)).toEqual(['text.startBoth']);
    expect(h.rec.speaker.log).toEqual([]);
    expect(h.rec.participant.log).toEqual([]);
  });

  it("answers with each leg's text session behind its own facade: audio in and info are the text session's, setSpeech the leg's voice", async () => {
    const h = await both();
    h.calls.length = 0;
    const pcm = new Int16Array(8);
    h.sessions.participant.appendAudio(pcm);
    h.sessions.participant.setSpeech!(false);
    h.sessions.speaker.endTurn();
    expect(h.calls).toEqual([['text.appendAudio', 'participant', pcm], ['voice.setOn', 'participant', false], ['text.endTurn', 'speaker']]);
    expect(h.sessions.speaker.info).toBe(h.text.started[0].sessions.speaker.info);
    expect(h.sessions.speaker.info.shared).toBe(true);
  });

  it('shared: stopping either leg stops its text session, then closes both voices; the other stop closes nothing twice', async () => {
    const h = await both();
    h.calls.length = 0;
    const stopping = h.sessions.participant.stop();
    expect(h.calls).toEqual([['text.stop', 'participant'], ['voice.close', 'speaker'], ['voice.close', 'participant']]);
    await stopping;
    await h.sessions.speaker.stop();
    expect(h.calls).toEqual([['text.stop', 'participant'], ['voice.close', 'speaker'], ['voice.close', 'participant'], ['text.stop', 'speaker']]);
  });

  it('split: stopping a leg stops its text session, then closes its own voice only', async () => {
    const h = await both({ shared: false });
    h.calls.length = 0;
    await h.sessions.speaker.stop();
    expect(h.calls).toEqual([['text.stop', 'speaker'], ['voice.close', 'speaker']]);
    translate(h.emit('participant'), 2, 'It is fine.');
    expect(h.of('participant', 'audio')).toHaveLength(1);
  });

  it('says tts_degraded on the leg whose speech unit cannot start, and goes on', async () => {
    const h = await both({ voice: { fails: new Error('no model') } });
    for (const leg of LEGS) expect(h.of(leg, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded' })]);
    translate(h.emit('speaker'), 2, 'こんにちは。');
    expect(h.rec.speaker.log.map((e) => e.kind)).toEqual(['degraded', 'segmentOpened', 'segmentText', 'segmentClosed']);
  });
});

describe('startCompositeBoth: which voice reads a translation (spec §7.2)', () => {
  it("a translation into the leg's own target is read by that leg's voice, on its own row, naming no voice", async () => {
    const h = await both();
    translate(h.emit('speaker'), 2, 'おはよう。');
    translate(h.emit('participant'), 4, 'Good morning.', 'en');
    expect(only(h.calls, 'voice.speak', 'voice.endUtterance')).toEqual([
      ['voice.speak', 'speaker', 2, 'おはよう。', [0, 5], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
      ['voice.speak', 'participant', 4, 'Good morning.', [0, 13], 'en', undefined],
      ['voice.endUtterance', 'participant', 4],
    ]);
    expect(h.of('speaker', 'audio')).toEqual([{ pcm: expect.any(Int16Array), ref: 2, range: [0, 5] }]);
    expect(h.of('participant', 'audio')).toEqual([{ pcm: expect.any(Int16Array), ref: 4, range: [0, 13] }]);
  });

  it("shared: a translation into the speaker's own language is read by the participant's voice, on the speaker's row, naming that voice; the speaker's leg speaks on after it", async () => {
    const h = await both();
    // The speaker's source is 'en'; they said a Japanese line, translated into English — the participant leg's target.
    translate(h.emit('speaker'), 2, 'It is fine.', 'en');
    expect(only(h.calls, 'voice.speak')).toEqual([['voice.speak', 'participant', 2, 'It is fine.', [0, 11], 'en', 'speaker']]);
    // The utterance's end reaches the row's own voice and the voice that read it.
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2], ['voice.endUtterance', 'participant', 2]]);
    // Its audio comes back on the speaker's row, named with the participant's voice.
    expect(h.of('speaker', 'audio')).toEqual([{ pcm: expect.any(Int16Array), ref: 2, range: [0, 11], voice: 'participant' }]);
    expect(h.of('participant', 'audio')).toHaveLength(0);
    h.voiceOf('participant')!.events.speechRanges({ ref: 2, ranges: [{ index: 0, range: [0, 11] }], home: 'speaker' });
    expect(h.of('speaker', 'speechRanges')).toEqual([{ ref: 2, ranges: [{ index: 0, range: [0, 11] }] }]);
    expect(h.of('participant', 'speechRanges')).toHaveLength(0);
    // A normal line afterwards is spoken by the speaker's own voice.
    translate(h.emit('speaker'), 4, 'おはよう。');
    expect(only(h.calls, 'voice.speak').slice(1)).toEqual([['voice.speak', 'speaker', 4, 'おはよう。', [0, 5], 'ja', undefined]]);
    expect(h.of('speaker', 'audio')[1]).toEqual({ pcm: expect.any(Int16Array), ref: 4, range: [0, 5] });
  });

  it("shared: text that came after its segment closed is read by the voice that reads its language, on the row's leg, and both voices end the utterance", async () => {
    const h = await both();
    translate(h.emit('speaker'), 2, 'おはよう');
    h.emit('speaker').lateSpeech!({ ref: 2, text: ' Fine.', span: [4, 10], language: 'en' });
    expect(only(h.calls, 'voice.speak', 'voice.endUtterance')).toEqual([
      ['voice.speak', 'speaker', 2, 'おはよう', [0, 4], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
      ['voice.speak', 'participant', 2, ' Fine.', [4, 10], 'en', 'speaker'],
      ['voice.endUtterance', 'speaker', 2],
      ['voice.endUtterance', 'participant', 2],
    ]);
    // Its audio returns on the speaker's row, naming the participant's voice, numbered after the row's own.
    expect(h.of('speaker', 'audio')).toEqual([
      { pcm: expect.any(Int16Array), ref: 2, range: [0, 4] },
      { pcm: expect.any(Int16Array), ref: 2, range: [4, 10], voice: 'participant' },
    ]);
    expect(h.of('speaker', 'lateSpeech')).toEqual([]);
  });

  it('shared: a row both voices read is numbered once, by the count they share', async () => {
    const h = await both();
    const e = h.emit('speaker');
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'おはよう。', stableLen: 5 });
    e.segmentText({ ref: 2, text: 'おはよう。 Fine.', stableLen: 11, language: 'en' });
    e.segmentClosed({ ref: 2 });
    expect(h.of('speaker', 'audio').map((a) => [a.range, a.voice])).toEqual([[[0, 5], undefined], [[5, 11], 'participant']]);
    expect(h.voiceOf('speaker')!.request.counts.get(2)).toBe(2);
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2], ['voice.endUtterance', 'participant', 2]]);
    h.voiceOf('participant')!.events.speechRanges({ ref: 2, ranges: [{ index: 1, range: [6, 11] }], home: 'speaker' });
    expect(checkConformance(h.rec.speaker.log, h.contexts.speaker)).toEqual([]);
  });

  it("shared: a translation into the other leg's language is read by nobody when that leg has no voice", async () => {
    const h = await both({ speaks: ['speaker'] });
    translate(h.emit('speaker'), 2, 'It is fine.', 'en');
    expect(only(h.calls, 'voice.speak')).toEqual([]);
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2]]);
  });

  it("shared: a row of a leg that does not speak is still read by the other leg's voice when it is in that leg's target, and by nobody otherwise", async () => {
    const h = await both({ speaks: ['speaker'] });
    // The participant's leg has no voice. Its translation into Japanese, the speaker leg's target, is read there.
    translate(h.emit('participant'), 2, 'だいじょうぶ。', 'ja');
    expect(only(h.calls, 'voice.speak')).toEqual([['voice.speak', 'speaker', 2, 'だいじょうぶ。', [0, 7], 'ja', 'participant']]);
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2]]);
    expect(h.of('participant', 'audio')).toEqual([{ pcm: expect.any(Int16Array), ref: 2, range: [0, 7], voice: 'speaker' }]);
    // Audio another leg's voice reads is no violation on a leg that does not speak.
    expect(checkConformance(h.rec.participant.log, h.contexts.participant)).toEqual([]);
    translate(h.emit('participant'), 4, 'It is fine.');
    expect(only(h.calls, 'voice.speak')).toHaveLength(1);
  });

  it("shared: a translation in a language that is no leg's target is read by nobody", async () => {
    const h = await both();
    translate(h.emit('speaker'), 2, 'Ça va.', 'fr');
    expect(only(h.calls, 'voice.speak')).toEqual([]);
  });

  it("split: a translation into the other leg's language is not read", async () => {
    const h = await both({ shared: false });
    translate(h.emit('speaker'), 2, 'It is fine.', 'en');
    expect(only(h.calls, 'voice.speak')).toEqual([]);
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2]]);
    expect(h.of('speaker', 'audio')).toHaveLength(0);
    expect(h.of('participant', 'audio')).toHaveLength(0);
  });

  it('split: the legs number their rows apart, so the same ref on each leg is counted on its own', async () => {
    const h = await both({ shared: false });
    translate(h.emit('speaker'), 2, 'おはよう。');
    translate(h.emit('participant'), 2, 'Good morning.');
    expect(h.voiceOf('speaker')!.request.counts.get(2)).toBe(1);
    expect(h.voiceOf('participant')!.request.counts.get(2)).toBe(1);
  });
});

describe('startCompositeBoth: speech off, reconnects and endings', () => {
  it('goes on feeding a voice that is switched off, and the other leg\'s rows it reads', async () => {
    const h = await both();
    h.sessions.participant.setSpeech!(false);
    translate(h.emit('participant'), 2, 'Good morning.');
    translate(h.emit('speaker'), 4, 'It is fine.', 'en');
    expect(only(h.calls, 'voice.speak').map((c) => [c[1], c[2]])).toEqual([['participant', 2], ['participant', 4]]);
    expect(h.of('participant', 'audio')).toHaveLength(0);
    expect(h.of('speaker', 'audio')).toHaveLength(0);
  });

  it("recycles a leg's voice before it passes that leg's reconnect on", async () => {
    const h = await both();
    h.calls.length = 0;
    h.emit('speaker').reconnected();
    expect(h.calls).toEqual([['voice.recycle', 'speaker']]);
    h.emit('participant').reconnected();
    expect(h.calls).toEqual([['voice.recycle', 'speaker'], ['voice.recycle', 'participant']]);
    expect(h.of('speaker', 'reconnected')).toHaveLength(1);
    expect(h.of('participant', 'reconnected')).toHaveLength(1);
  });

  it("closes a leg's voice when its text session fails, and nothing reaches that leg after it", async () => {
    const h = await both();
    h.emit('speaker').failed({ message: 'gone' });
    expect(only(h.calls, 'voice.close')).toEqual([['voice.close', 'speaker']]);
    // The participant's voice, asked earlier to read a row of the speaker's, answers late.
    h.voiceOf('participant')!.audio(2, undefined, 'speaker');
    expect(h.rec.speaker.log.map((e) => e.kind)).toEqual(['failed']);
  });

  it('drops audio and ranges the text sessions emit, with one frame per leg', async () => {
    const h = await both();
    h.emit('speaker').audio({ pcm: new Int16Array(4), ref: 2 });
    h.emit('speaker').audio({ pcm: new Int16Array(4), ref: 2 });
    h.emit('participant').speechRanges({ ref: 2, ranges: [] });
    expect(h.rec.speaker.log).toEqual([{ kind: 'frame', payload: { direction: 'in', type: 'composite.unexpected_audio', payload: { event: 'audio' } } }]);
    expect(h.rec.participant.log).toEqual([{ kind: 'frame', payload: { direction: 'in', type: 'composite.unexpected_audio', payload: { event: 'speechRanges' } } }]);
  });

  it('shared: after a stop no voice is asked anything more, for either leg\'s rows', async () => {
    const h = await both();
    const e = h.emit('speaker');
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'It is', stableLen: 5, language: 'en' });
    await h.sessions.participant.stop();
    h.calls.length = 0;
    e.segmentClosed({ ref: 2 });
    translate(h.emit('participant'), 4, 'Good morning.');
    expect(h.calls).toEqual([]);
  });
});

describe('startCompositeBoth: polish and voice routing', () => {
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const polishedOptimizer = (inputs: string[]) => {
    const clock = createVirtualClock(0);
    const transport: TextModelTransport = async (_url, init) => {
      const body = JSON.parse(init.body!) as { messages: Array<{ role: string; content: string }> };
      inputs.push(body.messages[body.messages.length - 1].content);
      return { status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: '磨いた訳です。' } }] }) };
    };
    return new SpeechOptimizer({
      clock,
      signal: new AbortController().signal,
      direction: { source: 'en', target: 'ja' },
      target: { service: 'openai', model: 'gpt-test', reasoning: 'lowest', maxTokens: 1024, transport },
    });
  };
  /** A leg's text events for one row that say anything of polish. */
  const polishOf = (h: Awaited<ReturnType<typeof both>>, leg: LegName, ref: number) =>
    h.of(leg, 'segmentText').filter((p) => p.ref === ref && ('polishing' in p || 'polishedFrom' in p));

  it('keeps a participant-voice row in shared Both on its normal feed: never polished', async () => {
    const inputs: string[] = [];
    const optimizer = polishedOptimizer(inputs);
    const h = await both({ speechOptimizer: optimizer });
    const e = h.emit('speaker');
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'It is fine.', stableLen: 11, language: 'en' });
    e.segmentClosed({ ref: 2 });
    await flush();
    expect(inputs).toEqual([]);
    expect(only(h.calls, 'voice.speak')).toEqual([
      ['voice.speak', 'participant', 2, 'It is fine.', [0, 11], 'en', 'speaker'],
    ]);
    expect(polishOf(h, 'speaker', 2)).toEqual([]);
    expect(h.of('speaker', 'segmentClosed')).toEqual([{ ref: 2 }]);
  });

  it('speaks a mixed-language row stretch by stretch by its own voice, never whole by its final language', async () => {
    const inputs: string[] = [];
    const optimizer = polishedOptimizer(inputs);
    const h = await both({ speechOptimizer: optimizer });
    const e = h.emit('speaker');
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'おはよう。', stableLen: 5 });
    e.segmentText({ ref: 2, text: 'おはよう。 Fine.', stableLen: 11, language: 'en' });
    e.segmentText({ ref: 2, text: 'おはよう。 Fine.よろしく。', stableLen: 16, language: 'ja' });
    e.segmentClosed({ ref: 2 });
    await flush();
    expect(inputs).toEqual([]);
    expect(only(h.calls, 'voice.speak')).toEqual([
      ['voice.speak', 'speaker', 2, 'おはよう。', [0, 5], 'ja', undefined],
      ['voice.speak', 'participant', 2, ' Fine.', [5, 11], 'en', 'speaker'],
      ['voice.speak', 'speaker', 2, 'よろしく。', [11, 16], 'ja', undefined],
    ]);
    expect(polishOf(h, 'speaker', 2)).toEqual([]);
  });

  /** Polish answered by hand, in the order it was asked. */
  const byHand = () => {
    const answers: Array<(words: string) => void> = [];
    const transport: TextModelTransport = () => new Promise((resolve) => {
      answers.push((words) => resolve({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: words } }] }) }));
    });
    const optimizer = new SpeechOptimizer({
      clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: { service: 'openai', model: 'gpt-test', reasoning: 'lowest', maxTokens: 1024, transport },
    });
    return { optimizer, answer: async (i: number, words: string) => { answers[i](words); await flush(); } };
  };
  type Emit = ReturnType<Awaited<ReturnType<typeof both>>['emit']>;
  /** A row that says my target language, then the other side's; left open. */
  const mixed = (e: Emit, ref: number) => {
    e.segmentOpened({ ref, side: 'translation' });
    e.segmentText({ ref, text: 'はい。', stableLen: 3 });
    e.segmentText({ ref, text: 'はい。 Fine.', stableLen: 9, language: 'en' });
  };
  const spokenOf = (h: Awaited<ReturnType<typeof both>>) => only(h.calls, 'voice.speak').map((c) => [c[1], c[2], c[3]]);

  it('holds a mixed-language row behind an earlier one still in polish, whole and in its order, and later rows behind it', async () => {
    const p = byHand();
    const h = await both({ speechOptimizer: p.optimizer });
    const e = h.emit('speaker');
    translate(e, 2, '一つ目。', 'ja');
    mixed(e, 4);
    e.segmentClosed({ ref: 4 });
    e.lateSpeech!({ ref: 4, text: 'では。', span: [9, 12], language: 'ja' });
    translate(e, 6, '三つ目。', 'ja');
    await p.answer(1, '磨いた三つ目。');
    expect(spokenOf(h)).toEqual([]);
    await p.answer(0, '磨いた一つ目。');
    expect(spokenOf(h)).toEqual([
      ['speaker', 2, '磨いた一つ目。'],
      ['speaker', 4, 'はい。'], ['participant', 4, ' Fine.'], ['speaker', 4, 'では。'],
      ['speaker', 6, '磨いた三つ目。'],
    ]);
    const order = h.calls.filter((c) => c[0] === 'voice.speak' || c[0] === 'voice.endUtterance').map((c) => `${c[0]} ${c[2]}`);
    expect(order.lastIndexOf('voice.endUtterance 4')).toBeGreaterThan(order.lastIndexOf('voice.speak 4'));
    expect(order.lastIndexOf('voice.endUtterance 4')).toBeLessThan(order.indexOf('voice.speak 6'));
  });

  it('goes on reading a mixed-language row as it comes once the one before it was read', async () => {
    const p = byHand();
    const h = await both({ speechOptimizer: p.optimizer });
    const e = h.emit('speaker');
    translate(e, 2, '一つ目。', 'ja');
    mixed(e, 4);
    await p.answer(0, '磨いた。');
    e.segmentText({ ref: 4, text: 'はい。 Fine.では。', stableLen: 12, language: 'ja' });
    expect(spokenOf(h)).toEqual([['speaker', 2, '磨いた。'], ['speaker', 4, 'はい。'], ['participant', 4, ' Fine.'], ['speaker', 4, 'では。']]);
  });

  it("reads a row wholly in the other side's language at once, though an earlier one is still in polish", async () => {
    const p = byHand();
    const h = await both({ speechOptimizer: p.optimizer });
    translate(h.emit('speaker'), 2, '一つ目。', 'ja');
    translate(h.emit('speaker'), 4, 'Fine.', 'en');
    expect(spokenOf(h)).toEqual([['participant', 4, 'Fine.']]);
  });

  it('drops a held row on Clear, also what it says after, and on stop; the next row is spoken', async () => {
    const p = byHand();
    const h = await both({ speechOptimizer: p.optimizer });
    const e = h.emit('speaker');
    translate(e, 2, '一つ目。', 'ja');
    mixed(e, 4);
    p.optimizer.cancelAll();
    e.segmentText({ ref: 4, text: 'はい。 Fine.では。', stableLen: 12, language: 'ja' });
    e.segmentClosed({ ref: 4 });
    e.lateSpeech!({ ref: 4, text: 'ね。', span: [12, 14], language: 'ja' });
    await flush();
    expect(spokenOf(h)).toEqual([]);
    translate(e, 6, '三つ目。', 'ja');
    await p.answer(1, '磨いた三つ目。');
    expect(spokenOf(h)).toEqual([['speaker', 6, '磨いた三つ目。']]);

    translate(e, 8, '四つ目。', 'ja');
    mixed(e, 10);
    e.closed({ reason: 'gone' });
    await flush();
    expect(spokenOf(h)).toHaveLength(1);
  });

  it('reads nothing of a row a Clear emptied before it changed language', async () => {
    const p = byHand();
    const h = await both({ speechOptimizer: p.optimizer });
    const e = h.emit('speaker');
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'はい。', stableLen: 3 });
    p.optimizer.cancelAll();
    e.segmentText({ ref: 2, text: 'はい。 Fine.', stableLen: 9, language: 'en' });
    e.segmentClosed({ ref: 2 });
    await flush();
    expect(spokenOf(h)).toEqual([]);
    expect(h.of('speaker', 'segmentClosed')).toEqual([{ ref: 2 }]);
  });

  it('polishes a speaker-target row once: the row says it polishes, takes the polished words, then closes and is spoken by the speaker voice', async () => {
    const inputs: string[] = [];
    const optimizer = polishedOptimizer(inputs);
    const h = await both({ speechOptimizer: optimizer });
    translate(h.emit('speaker'), 2, '生の訳です。', 'ja');
    expect(polishOf(h, 'speaker', 2)).toEqual([{ ref: 2, text: '生の訳です。', polishing: true }]);
    expect(h.of('speaker', 'segmentClosed')).toEqual([]);
    await flush();
    const spoken = '磨いた訳です。';
    expect(inputs).toEqual(['<translation>生の訳です。</translation>']);
    expect(polishOf(h, 'speaker', 2)).toEqual([
      { ref: 2, text: '生の訳です。', polishing: true },
      { ref: 2, text: spoken, polishing: false, polishedFrom: '生の訳です。' },
    ]);
    expect(h.of('speaker', 'segmentClosed')).toEqual([{ ref: 2 }]);
    expect(only(h.calls, 'voice.speak')).toEqual([
      ['voice.speak', 'speaker', 2, spoken, [0, spoken.length], 'ja', undefined],
    ]);
    expect(checkConformance(h.rec.speaker.log, h.contexts.speaker)).toEqual([]);
  });

  it('reads late speech by its language, behind the polished words of a row that was polished', async () => {
    const inputs: string[] = [];
    const optimizer = polishedOptimizer(inputs);
    const h = await both({ speechOptimizer: optimizer });
    const e = h.emit('speaker');

    // Participant-voice English row in shared Both: bypassed to normal feed and read by participant voice.
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'Fine.', stableLen: 5, language: 'en' });
    e.segmentClosed({ ref: 2 });
    e.lateSpeech!({ ref: 2, text: ' Really.', span: [5, 12], language: 'en' });

    // Speaker-target Japanese row, polished: English that comes meanwhile is not polished into it, but read after it.
    translate(e, 4, '生の訳です。', 'ja');
    e.lateSpeech!({ ref: 4, text: ' Yes.', span: [6, 11], language: 'en' });
    await flush();
    e.lateSpeech!({ ref: 4, text: 'あと。', span: [11, 14], language: 'ja' });

    const speaks = only(h.calls, 'voice.speak');
    expect(speaks).toEqual(expect.arrayContaining([
      ['voice.speak', 'participant', 2, 'Fine.', [0, 5], 'en', 'speaker'],
      ['voice.speak', 'participant', 2, ' Really.', [5, 12], 'en', 'speaker'],
    ]));
    expect(speaks.filter((c) => c[2] === 2)).toHaveLength(2);
    expect(speaks.filter((c) => c[2] === 4)).toEqual([
      ['voice.speak', 'speaker', 4, '磨いた訳です。', [0, 7], 'ja', undefined],
      ['voice.speak', 'participant', 4, ' Yes.', [7, 12], 'en', 'speaker'],
      ['voice.speak', 'speaker', 4, 'あと。', [12, 15], 'ja', undefined],
    ]);
    expect(inputs).toEqual(['<translation>生の訳です。</translation>']);
    expect(polishOf(h, 'speaker', 2)).toEqual([]);
    const polished = polishOf(h, 'speaker', 4);
    expect(polished[polished.length - 1]).toMatchObject({ text: '磨いた訳です。 Yes.', polishedFrom: '生の訳です。 Yes.' });
  });
});
