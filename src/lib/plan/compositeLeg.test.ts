// src/lib/plan/compositeLeg.test.ts
import { describe, expect, it, vi } from 'vitest';
import { AdapterStartError } from '../contract/adapter';
import type { AdapterEvents, AdapterSession, EnginePacing, SessionContext } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { recordEvents } from '../contract/events';
import { runScenario, scenarioNames, type AdapterHarness } from '../contract/testing/scenarios';
import type { LegName } from '../conversation/types';
import type { SharedSettings } from '../run/types';
import { buildPlan, startComposite } from './composite';
import { CompositeLeg, type PlanRequest } from './compositeLeg';
import { unitFor } from './read';
import { planOf, stubProvider, stubSpeechUnit, stubTextUnit, textAndSpeechPlan, type StubCalls } from './testing';
import type { PlanConfigs, PlannedUnit, RunPlan } from './types';
import { SpeechOptimizer } from '../textModel/optimize';
import type { TextModelAnswer, TextModelTransport } from '../textModel/client';

const SPEAKS: SessionContext = { direction: { source: 'en', target: 'ja' }, speech: true, turns: 'auto' };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
/** The `n`th item from the end of a list. */
const last = <T,>(list: readonly T[], n = 1): T | undefined => list[list.length - n];
/** The calls of a list, by name. */
const named = (calls: StubCalls) => calls.map((c) => c[0]);
const only = (calls: StubCalls, what: string) => calls.filter((c) => c[0] === what);

interface Options {
  context?: SessionContext;
  text?: Parameters<typeof stubTextUnit>[1];
  voice?: Parameters<typeof stubSpeechUnit>[1];
  leg?: LegName;
  pacing?: EnginePacing;
  speechOptimizer?: SpeechOptimizer;
}

/** A leg over a stub text unit and a stub speech unit, started; the text unit's events and the voice are at hand. */
function leg(o: Options = {}) {
  const calls: StubCalls = [];
  const text = stubTextUnit(calls, o.text);
  const voice = stubSpeechUnit(calls, o.voice);
  const plan = textAndSpeechPlan(text.planned, voice.planned);
  const configs: PlanConfigs = new Map<PlannedUnit, unknown>([[text.planned, { unit: 'text' }], [voice.planned, { unit: 'voice' }]]);
  const controller = new AbortController();
  const credentials = (unit: PlannedUnit) => (unit === text.planned ? { key: 'text' } : { key: 'voice' });
  const request: PlanRequest = { context: o.context ?? SPEAKS, config: configs, credentials, clock: createVirtualClock(0), signal: controller.signal, ...(o.pacing ? { pacing: o.pacing } : {}), ...(o.speechOptimizer ? { speechOptimizer: o.speechOptimizer } : {}) };
  const rec = recordEvents();
  const starting = o.leg ? startComposite(plan, request, rec.events, o.leg) : startComposite(plan, request, rec.events);
  return { calls, text, voice, plan, request, controller, rec, starting, emit: () => text.starts[0].events, said: () => rec.log.map((e) => e.kind) };
}

/** A translation segment said whole and closed. */
function translate(events: AdapterEvents, ref: number, text: string, language?: string) {
  events.segmentOpened({ ref, side: 'translation' });
  events.segmentText({ ref, text, stableLen: text.length, ...(language ? { language } : {}) });
  events.segmentClosed({ ref });
}

describe('startComposite over a text unit and a speech unit: what can start', () => {
  it('rejects with plan_unsupported for any other shape of two units, and starts neither', async () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const other = stubTextUnit(calls);
    const shapes: RunPlan[] = [
      // Two text units.
      { units: [text.planned, other.planned], byStage: { transcription: text.planned, translation: text.planned, speech: other.planned } },
      // Transcription and translation on different units.
      { units: [text.planned, voice.planned], byStage: { transcription: text.planned, translation: voice.planned, speech: voice.planned } },
      // Three units.
      { units: [text.planned, other.planned, voice.planned], byStage: { transcription: text.planned, translation: other.planned, speech: voice.planned } },
    ];
    for (const plan of shapes) {
      const started = startComposite(plan, { context: SPEAKS, config: new Map(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal }, recordEvents().events);
      await expect(started).rejects.toBeInstanceOf(AdapterStartError);
      await expect(started).rejects.toMatchObject({ code: 'plan_unsupported' });
    }
    expect(calls).toEqual([]);
  });
});

describe('startComposite over a text unit and a speech unit: order (spec §7.4)', () => {
  it('creates the speech session and opens it, then starts the text unit; each with its own config and credentials', async () => {
    const h = leg();
    await h.starting;
    expect(named(h.calls)).toEqual(['voice.start', 'voice.open', 'text.start']);
    const [voice] = h.voice.voices;
    expect(voice.request).toMatchObject({ leg: 'speaker', context: SPEAKS, config: { unit: 'voice' }, credentials: { key: 'voice' } });
    expect(voice.request.clock).toBe(h.request.clock);
    expect(voice.request.signal).toBe(h.request.signal);
    expect(voice.request.counts).toBeInstanceOf(Map);
    const [text] = h.text.starts;
    expect(text.request).toMatchObject({ config: { unit: 'text' }, credentials: { key: 'text' }, clock: h.request.clock, signal: h.request.signal });
  });

  it('hands the text unit a context that does not speak, and the speech unit the one that does', async () => {
    const h = leg();
    await h.starting;
    expect(h.text.starts[0].request.context).toEqual({ ...SPEAKS, speech: false });
    expect(h.voice.voices[0].request.context).toEqual(SPEAKS);
  });

  it('names the leg it was told to the speech unit', async () => {
    const h = leg({ leg: 'participant' });
    await h.starting;
    expect(h.voice.voices[0].request.leg).toBe('participant');
  });

  it("does not await the speech session's open", async () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const never = new Promise<void>(() => {});
    const unit = { ...voice.planned.unit, startSpeech: vi.fn(() => ({ open: () => never, speak: () => {}, endUtterance: () => {}, setOn: () => {}, close: () => {} })) };
    const planned: PlannedUnit = { ...voice.planned, unit };
    const plan = textAndSpeechPlan(text.planned, planned);
    const session = await startComposite(plan, { context: SPEAKS, config: new Map(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal }, recordEvents().events);
    expect(session).toBeDefined();
  });

  it('stops the text session first, then closes the speech session, before its first await', async () => {
    const h = leg();
    const session = await h.starting;
    h.calls.length = 0;
    const stopping = session.stop();
    expect(named(h.calls)).toEqual(['text.stop', 'voice.close']);
    await stopping;
    expect(named(h.calls)).toEqual(['text.stop', 'voice.close']);
  });

  it('closes the speech session once, however often it is stopped', async () => {
    const h = leg();
    const session = await h.starting;
    await session.stop();
    await session.stop();
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });

  it("closes the speech session and rejects with the text unit's own error when the text unit fails to start", async () => {
    const error = new AdapterStartError('No such key.', 'invalid_key');
    const h = leg({ text: { fails: error } });
    await expect(h.starting).rejects.toBe(error);
    expect(named(h.calls)).toEqual(['voice.start', 'voice.open', 'text.start', 'voice.close']);
    expect(h.rec.log).toEqual([]);
  });

  it('closes the speech session when the start is cancelled while the text unit opens', async () => {
    const h = leg({ text: { held: true } });
    h.controller.abort(new Error('cancelled'));
    await expect(h.starting).rejects.toThrow('cancelled');
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });
});

describe('startComposite over a text unit and a speech unit: the text unit\'s events', () => {
  it('passes every event on unchanged', async () => {
    const h = leg();
    await h.starting;
    const e = h.emit();
    const payloads = {
      segmentOpened: { ref: 1, side: 'source' as const, person: 'A' },
      segmentText: { ref: 1, text: 'Hello.', heard: { pieces: [], stableLen: 6 } },
      segmentClosed: { ref: 1 },
      reconnecting: { attempt: 1 },
      reconnected: { attempts: 1 },
      degraded: { code: 'tts_degraded' as const, message: 'm' },
      loading: { stage: 'model', done: 1, total: 2 },
      busy: true,
      frame: { direction: 'in' as const, type: 'stt.tokens' },
      closed: { reason: 'server' },
    };
    e.segmentOpened(payloads.segmentOpened);
    e.segmentText(payloads.segmentText);
    e.segmentClosed(payloads.segmentClosed);
    e.reconnecting(payloads.reconnecting);
    e.reconnected(payloads.reconnected as never);
    e.degraded(payloads.degraded);
    e.loading(payloads.loading);
    e.busy(payloads.busy);
    e.frame(payloads.frame);
    e.closed(payloads.closed);
    expect(h.said()).toEqual(Object.keys(payloads));
    h.rec.log.forEach((entry) => expect(entry.payload).toBe(payloads[entry.kind as keyof typeof payloads]));
  });

  it('passes a failure on unchanged, and closes the speech session', async () => {
    const h = leg();
    await h.starting;
    const failure = { message: 'gone', code: 'network' };
    h.emit().failed(failure);
    expect(h.rec.log).toEqual([{ kind: 'failed', payload: failure }]);
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });

  it('drops audio and ranges the text unit emits, and reports them once as a frame', async () => {
    const h = leg();
    await h.starting;
    h.emit().audio({ pcm: new Int16Array(4), ref: 2 });
    h.emit().speechRanges({ ref: 2, ranges: [] });
    h.emit().speechPiece!({ ref: 2, receivedAt: 0, freeAt: 0, completeAt: 0 });
    h.emit().audio({ pcm: new Int16Array(4), ref: 2 });
    expect(h.rec.log).toEqual([{ kind: 'frame', payload: { direction: 'in', type: 'composite.unexpected_audio', payload: { event: 'audio' } } }]);
  });
});

describe('startComposite over a text unit and a speech unit: speech', () => {
  it('feeds each stable stretch of a translation to the speech session, then the end of the utterance', async () => {
    const h = leg();
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 1, side: 'source' });
    e.segmentText({ ref: 1, text: 'Hello, world.' });
    e.segmentClosed({ ref: 1 });
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'こんにちは、世', stableLen: 6 });
    e.segmentText({ ref: 2, text: 'こんにちは、世界。', stableLen: 9 });
    e.segmentClosed({ ref: 2 });
    expect(h.calls.filter((c) => c[0] === 'voice.speak' || c[0] === 'voice.endUtterance')).toEqual([
      ['voice.speak', 'speaker', 2, 'こんにちは、', [0, 6], 'ja', undefined],
      ['voice.speak', 'speaker', 2, '世界。', [6, 9], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
    ]);
  });

  it('does not read a translation in a language that is not the leg\'s target, and still ends its utterance', async () => {
    const h = leg();
    await h.starting;
    translate(h.emit(), 2, 'It is fine.', 'en');
    expect(only(h.calls, 'voice.speak')).toEqual([]);
    expect(only(h.calls, 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2]]);
  });

  it("passes the speech session's audio and ranges on as the leg's own, the segment's text first", async () => {
    const h = leg({ voice: { answers: true } });
    await h.starting;
    translate(h.emit(), 2, 'こんにちは。');
    const [voice] = h.voice.voices;
    voice.audio(2);
    voice.events.speechRanges({ ref: 2, ranges: [{ index: 1, range: [3, 6] }] });
    expect(h.said()).toEqual(['segmentOpened', 'segmentText', 'audio', 'segmentClosed', 'audio', 'speechRanges']);
    const audio = h.rec.log.filter((e) => e.kind === 'audio').map((e) => e.payload);
    expect(audio[0]).toEqual({ pcm: expect.any(Int16Array), ref: 2, range: [0, 6] });
    expect(audio[1]).toEqual({ pcm: expect.any(Int16Array), ref: 2 });
    expect(h.rec.log[5].payload).toEqual({ ref: 2, ranges: [{ index: 1, range: [3, 6] }] });
    expect(voice.request.counts.get(2)).toBe(2);
  });

  it("passes the speed a speech session spoke its audio at on", async () => {
    const h = leg({ voice: { answers: true } });
    await h.starting;
    translate(h.emit(), 2, 'こんにちは。');
    const [voice] = h.voice.voices;
    voice.events.audio({ pcm: new Int16Array(4), ref: 2, speed: 1.3 });
    voice.events.audio({ pcm: new Int16Array(4), ref: 2 });
    const audio = h.rec.log.filter((e) => e.kind === 'audio').map((e) => e.payload).filter((p) => p.pcm.length === 4);
    expect(audio).toHaveLength(2);
    expect(audio[0]).toMatchObject({ ref: 2, speed: 1.3 });
    expect(audio[1]).not.toHaveProperty('speed');
  });

  it("a voice's piece reaches the leg's events", async () => {
    const h = leg();
    await h.starting;
    const piece = { ref: 2, range: [0, 6] as [number, number], receivedAt: 10, freeAt: 20, completeAt: 30, firstAudioAt: 40 };
    h.voice.voices[0].events.speechPiece!(piece);
    h.voice.voices[0].events.speechPiece!({ ...piece, home: 'speaker' });
    expect(h.rec.log).toEqual([{ kind: 'speechPiece', payload: piece }, { kind: 'speechPiece', payload: piece }]);
  });

  it("a piece of the other leg's row goes to that leg with voice set", () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const request = { context: SPEAKS, config: new Map<PlannedUnit, unknown>(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal };
    const rec = { speaker: recordEvents(), participant: recordEvents() };
    const participant = new CompositeLeg('participant', text.planned, voice.planned, request, rec.participant.events);
    const speaker = new CompositeLeg('speaker', text.planned, voice.planned, request, rec.speaker.events, {
      speak: () => {}, end: () => {}, leg: (name) => (name === 'participant' ? participant : undefined),
    });
    speaker.openVoice(new Map());
    voice.voices[0].events.speechPiece!({ ref: 2, receivedAt: 10, freeAt: 20, completeAt: 30, home: 'participant' });
    expect(rec.participant.log).toEqual([{ kind: 'speechPiece', payload: { ref: 2, receivedAt: 10, freeAt: 20, completeAt: 30, voice: 'speaker' } }]);
    expect(rec.speaker.log).toEqual([]);
  });

  it('a piece after the voice closed is dropped', async () => {
    const h = leg();
    const session = await h.starting;
    await session.stop();
    h.voice.voices[0].events.speechPiece!({ ref: 2, receivedAt: 10, freeAt: 20, completeAt: 30 });
    expect(h.rec.log).toEqual([]);
  });

  it("passes the speech session's frames on", async () => {
    const h = leg();
    await h.starting;
    const frame = { direction: 'out' as const, type: 'tts.start' };
    h.voice.voices[0].events.frame(frame);
    expect(h.rec.log).toEqual([{ kind: 'frame', payload: { ...frame, runStage: 'speech' } }]);
  });

  it('switches the speech session with setSpeech, and goes on feeding it while speech is off', async () => {
    const h = leg();
    const session = await h.starting;
    session.setSpeech!(false);
    translate(h.emit(), 2, 'こんにちは。');
    session.setSpeech!(true);
    expect(named(h.calls).slice(3)).toEqual(['voice.setOn', 'voice.speak', 'voice.endUtterance', 'voice.setOn']);
    expect(only(h.calls, 'voice.setOn').map((c) => c[2])).toEqual([false, true]);
  });

  it('recycles the speech session before it passes on a reconnect, and does not forget an open translation', async () => {
    const h = leg();
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'こんにちは、世', stableLen: 6 });
    h.calls.length = 0;
    const order: string[] = [];
    h.calls.push = ((...c: unknown[][]) => { order.push(...c.map((x) => String(x[0]))); return 0; }) as never;
    h.rec.log.push = ((...entries: Array<{ kind: string }>) => { order.push(...entries.map((x) => x.kind)); return 0; }) as never;
    e.reconnecting({ attempt: 1 });
    e.reconnected();
    e.segmentText({ ref: 2, text: 'こんにちは、世界。', stableLen: 9 });
    expect(order).toEqual(['reconnecting', 'voice.recycle', 'reconnected', 'segmentText', 'voice.speak']);
  });

  it('passes on a reconnect when the speech session has no recycle', async () => {
    const h = leg({ voice: { recycles: false } });
    await h.starting;
    h.emit().reconnected();
    expect(h.said()).toEqual(['reconnected']);
  });

  it("passes the speech session's degradation on, with its code", async () => {
    const h = leg();
    await h.starting;
    const degraded = { code: 'tts_degraded' as const, message: 'The voice is gone.', reason: 'tts_408' };
    h.voice.voices[0].events.degraded(degraded);
    expect(h.rec.log).toEqual([{ kind: 'degraded', payload: { ...degraded, runStage: 'speech' } }]);
  });

  it('goes on without speech when the speech unit cannot start: one tts_degraded once the leg is open, and subtitles as before', async () => {
    const cause = new Error('no model');
    const h = leg({ voice: { fails: cause }, text: { held: true } });
    await flush();
    expect(h.rec.log).toEqual([]);
    h.text.starts[0].open();
    const session = await h.starting;
    expect(h.rec.log).toEqual([{ kind: 'degraded', payload: { code: 'tts_degraded', message: expect.stringContaining('no model'), cause, runStage: 'speech' } }]);
    translate(h.emit(), 2, 'こんにちは。');
    session.setSpeech!(false);
    h.emit().reconnected();
    await session.stop();
    expect(h.said()).toEqual(['degraded', 'segmentOpened', 'segmentText', 'segmentClosed', 'reconnected']);
    expect(named(h.calls)).toEqual(['voice.start', 'text.start', 'text.stop']);
  });

  it('closes a speech session whose open rejects, says tts_degraded once, and asks nothing more of it', async () => {
    const cause = new Error('refused');
    const h = leg({ voice: { openFails: cause } });
    const session = await h.starting;
    await flush();
    expect(h.rec.log).toEqual([{ kind: 'degraded', payload: { code: 'tts_degraded', message: expect.stringContaining('refused'), cause, runStage: 'speech' } }]);
    translate(h.emit(), 2, 'こんにちは。');
    session.setSpeech!(false);
    h.emit().reconnected();
    await session.stop();
    expect(named(h.calls)).toEqual(['voice.start', 'voice.open', 'text.start', 'voice.close', 'text.stop']);
  });

  it('says nothing of a speech unit that could not start when the text unit fails to start too', async () => {
    const error = new Error('refused');
    const h = leg({ voice: { fails: new Error('no model') }, text: { fails: error } });
    await expect(h.starting).rejects.toBe(error);
    expect(h.rec.log).toEqual([]);
  });

  it("a two-unit plan files a speech failure under the speech unit's provider", async () => {
    const h = leg({ text: { provider: { id: 'fake' } }, voice: { provider: { id: 'fake_voice' } } });
    await h.starting;
    h.voice.voices[0].events.degraded({ code: 'tts_stopped', message: 'The voice is gone.' });
    h.voice.voices[0].events.frame({ direction: 'in', type: 'voice.note', payload: {} });
    const [degraded, frame] = h.rec.log;
    // The run files an error under the unit of the stage the event names (`providerOf` in `session/run.ts`).
    for (const e of [degraded, frame]) expect(e.payload).toMatchObject({ runStage: 'speech' });
    expect(unitFor(h.plan, (degraded.payload as { runStage: 'speech' }).runStage)!.provider.id).toBe('fake_voice');
  });

  it("leaves the text unit's own events untagged", async () => {
    const h = leg();
    await h.starting;
    h.emit().degraded({ code: 'tts_degraded', message: 'm' });
    expect(h.rec.log).toEqual([{ kind: 'degraded', payload: { code: 'tts_degraded', message: 'm' } }]);
  });

  it('holds what the speech session says of itself while the text unit opens, and says it once the leg is open', async () => {
    const h = leg({ text: { held: true } });
    await flush();
    // A voice with no key says so as it opens, before the text unit has.
    const noKey = { code: 'tts_degraded' as const, message: 'No key for speech.' };
    const lost = { code: 'tts_stopped' as const, message: 'The voice is gone.', reason: 'tts_408' };
    h.voice.voices[0].events.degraded(noKey);
    h.voice.voices[0].events.degraded(lost);
    expect(h.rec.log).toEqual([]);
    h.text.starts[0].open();
    await h.starting;
    expect(h.rec.log).toEqual([{ kind: 'degraded', payload: { ...noKey, runStage: 'speech' } }, { kind: 'degraded', payload: { ...lost, runStage: 'speech' } }]);
    // Once open, a degradation passes on at once, and the held ones are not said again.
    h.voice.voices[0].events.degraded(lost);
    expect(h.said()).toEqual(['degraded', 'degraded', 'degraded']);
  });

  it('says nothing of what the speech session said of itself when the text unit fails to start', async () => {
    const error = new Error('refused');
    const h = leg({ text: { held: true } });
    await flush();
    h.voice.voices[0].events.degraded({ code: 'tts_degraded', message: 'No key for speech.' });
    h.text.starts[0].refuse(error);
    await expect(h.starting).rejects.toBe(error);
    expect(h.rec.log).toEqual([]);
  });

  it('a voice whose open rejects while the text unit is still starting says so only once the leg is open', async () => {
    const cause = new Error('refused');
    const h = leg({ voice: { openFails: cause }, text: { held: true } });
    await flush();
    // The voice is already closed, and nothing has been said of it: the start can still fail.
    expect(named(h.calls)).toEqual(['voice.start', 'voice.open', 'text.start', 'voice.close']);
    expect(h.rec.log).toEqual([]);
    h.text.starts[0].open();
    const session = await h.starting;
    await flush();
    const lost = { kind: 'degraded', payload: { code: 'tts_degraded', message: expect.stringContaining('refused'), cause, runStage: 'speech' } };
    expect(h.rec.log).toEqual([lost]);
    // Said once: nothing more of the voice follows, whatever the leg goes on to do.
    translate(h.emit(), 2, 'こんにちは。');
    await session.stop();
    expect(h.rec.log.filter((e) => e.kind === 'degraded')).toEqual([lost]);
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });

  it('a voice whose open rejects while the text unit is still starting says nothing when the text unit then fails to start', async () => {
    const error = new Error('no connection');
    const h = leg({ voice: { openFails: new Error('refused') }, text: { held: true } });
    await flush();
    expect(h.rec.log).toEqual([]);
    h.text.starts[0].refuse(error);
    await expect(h.starting).rejects.toBe(error);
    await flush();
    expect(h.rec.log).toEqual([]);
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });

  it('reads text that came after its segment closed, then ends the utterance again, and passes nothing of it on', async () => {
    const h = leg();
    await h.starting;
    translate(h.emit(), 2, 'こんにちは');
    h.emit().lateSpeech!({ ref: 2, text: '。', span: [5, 6], language: 'ja' });
    expect(h.calls.filter((c) => c[0] === 'voice.speak' || c[0] === 'voice.endUtterance')).toEqual([
      ['voice.speak', 'speaker', 2, 'こんにちは', [0, 5], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
      ['voice.speak', 'speaker', 2, '。', [5, 6], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
    ]);
    expect(h.said()).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
  });

  it('does not read late text in a language that is not the leg\'s target, and still ends its utterance; nothing once stopped', async () => {
    const h = leg();
    const session = await h.starting;
    h.emit().lateSpeech!({ ref: 2, text: 'Fine.', span: [0, 5], language: 'en' });
    expect(h.calls.filter((c) => c[0] === 'voice.speak' || c[0] === 'voice.endUtterance')).toEqual([['voice.endUtterance', 'speaker', 2]]);
    await session.stop();
    h.emit().lateSpeech!({ ref: 2, text: '。', span: [5, 6], language: 'ja' });
    expect(only(h.calls, 'voice.speak')).toEqual([]);
  });

  it('starts no speech session for a leg that does not speak', async () => {
    const h = leg({ context: { ...SPEAKS, speech: false } });
    const session = await h.starting;
    translate(h.emit(), 2, 'こんにちは。');
    session.setSpeech?.(true);
    await session.stop();
    expect(named(h.calls)).toEqual(['text.start', 'text.stop']);
    expect(h.said()).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
  });
});

describe('startComposite over a text unit and a speech unit: pacing', () => {
  it('hands the request’s pacing to the voice, and none when the request has none', async () => {
    const pacing = { speedFor: () => 1 };
    const withPacing = leg({ pacing });
    const plain = leg();
    await Promise.all([withPacing.starting, plain.starting]);
    expect(withPacing.voice.voices[0].request.pacing).toBe(pacing);
    expect(plain.voice.voices[0].request).not.toHaveProperty('pacing');
  });
});

describe('startComposite over a text unit and a speech unit: after the end', () => {
  it('asks nothing more of the speech session, and passes nothing of it on, once stopped', async () => {
    const h = leg({ voice: { answers: true } });
    const session = await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'こんにちは、世', stableLen: 6 });
    await session.stop();
    h.calls.length = 0;
    h.rec.log.length = 0;
    e.segmentClosed({ ref: 2 });
    session.setSpeech!(false);
    const [voice] = h.voice.voices;
    voice.audio(2);
    voice.events.frame({ direction: 'in', type: 'tts.late' });
    voice.events.degraded({ code: 'tts_degraded', message: 'late' });
    expect(h.calls).toEqual([]);
    expect(h.said()).toEqual(['segmentClosed']);
  });

  it('passes on a frame the speech session says while it closes at a stop, and nothing while it closes after a failure', async () => {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const sayOnClose = (planned: PlannedUnit): PlannedUnit => ({
      ...planned,
      unit: {
        ...planned.unit,
        startSpeech: (request, events) => {
          const inner = planned.unit.startSpeech!(request, events);
          return { ...inner, close: () => { events.frame({ direction: 'out', type: 'tts.end' }); inner.close(); } };
        },
      },
    });
    const plan = textAndSpeechPlan(text.planned, sayOnClose(voice.planned));
    const start = (rec: ReturnType<typeof recordEvents>) =>
      startComposite(plan, { context: SPEAKS, config: new Map(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal }, rec.events);
    const stopped = recordEvents();
    await (await start(stopped)).stop();
    expect(stopped.log.map((e) => e.kind)).toEqual(['frame']);
    const failed = recordEvents();
    await start(failed);
    text.starts[1].events.failed({ message: 'gone' });
    expect(failed.log.map((e) => e.kind)).toEqual(['failed']);
  });
});

describe('CompositeLeg: a voice is not started for a leg that has ended', () => {
  /** A leg whose voice the caller opens itself, as both legs started together have theirs opened. */
  function made() {
    const calls: StubCalls = [];
    const text = stubTextUnit(calls);
    const voice = stubSpeechUnit(calls);
    const request = { context: SPEAKS, config: new Map<PlannedUnit, unknown>(), credentials: () => ({}), clock: createVirtualClock(0), signal: new AbortController().signal };
    const rec = recordEvents();
    return { calls, rec, leg: new CompositeLeg('speaker', text.planned, voice.planned, request, rec.events) };
  }

  it('starts the voice of a leg that goes on', () => {
    const h = made();
    h.leg.openVoice(new Map());
    expect(named(h.calls)).toEqual(['voice.start', 'voice.open']);
    expect(h.leg.speaks).toBe(true);
  });

  it.each([
    ['its text session failed', (leg: CompositeLeg) => leg.textEvents.failed({ message: 'gone' })],
    ['its text session closed', (leg: CompositeLeg) => leg.textEvents.closed({ reason: 'server' })],
    ['it was cut', (leg: CompositeLeg) => leg.cut()],
  ] as const)('starts none once %s, and says nothing of it', (_what, end) => {
    const h = made();
    end(h.leg);
    const said = h.rec.log.length;
    h.leg.openVoice(new Map());
    h.leg.opened();
    expect(h.calls).toEqual([]);
    expect(h.leg.speaks).toBe(false);
    expect(h.rec.log).toHaveLength(said);
  });
});

describe("startComposite over a text unit and a speech unit: the text session's own", () => {
  it('passes audio, text and the turn calls to the text session, and answers with its info', async () => {
    const h = leg();
    const session = await h.starting;
    h.calls.length = 0;
    const pcm = new Int16Array(8);
    session.appendAudio(pcm);
    session.appendText('typed');
    session.beginTurn();
    session.endTurn();
    session.cancelTurn();
    expect(h.calls).toEqual([['text.appendAudio', pcm], ['text.appendText', 'typed'], ['text.beginTurn'], ['text.endTurn'], ['text.cancelTurn']]);
    expect(session.info).toBe(h.text.starts[0].session.info);
  });

  it('has agentText and networkRestored only when the text session has them, and they are the text session\'s', async () => {
    const without = await leg().starting;
    expect(without.agentText).toBeUndefined();
    expect(without.networkRestored).toBeUndefined();
    const agentText = vi.fn(() => true);
    const networkRestored = vi.fn();
    const session = await leg({ text: { session: { agentText, networkRestored } } }).starting;
    expect(session.agentText!('こんにちは', true)).toBe(true);
    expect(agentText).toHaveBeenCalledWith('こんにちは', true);
    session.networkRestored!();
    expect(networkRestored).toHaveBeenCalledTimes(1);
  });
});

describe('buildPlan over several units', () => {
  const shared = { pauses: { sourceSeconds: 1, translationSeconds: 1 }, reversed: () => false, segmentation: { mode: 'off', sentencesPerRow: 0 }, speaks: true } as unknown as SharedSettings;
  const units = (context: SessionContext) => {
    const builds = [vi.fn(() => ({})), vi.fn(() => ({}))];
    const text: PlannedUnit = { ...planOf(stubProvider('soniox', { build: builds[0] })).units[0], stages: ['transcription', 'translation'] };
    const voice: PlannedUnit = { ...planOf(stubProvider('edge', { build: builds[1] })).units[0], stages: ['speech'] };
    buildPlan(textAndSpeechPlan(text, voice), context, { accounts: { soniox: { settings: 's', credentials: {} }, edge: { settings: 'e', credentials: {} } } }, shared);
    return builds;
  };

  it('builds a unit that does not serve speech with a context that does not speak, and the speech unit with the leg\'s own', () => {
    const [text, voice] = units(SPEAKS);
    expect(text).toHaveBeenCalledWith({ ...SPEAKS, speech: false }, 's', shared);
    expect(voice).toHaveBeenCalledWith(SPEAKS, 'e', shared);
  });

  it('builds every unit without speech for a leg that does not speak', () => {
    const silent = { ...SPEAKS, speech: false };
    const [text, voice] = units(silent);
    expect(text).toHaveBeenCalledWith(silent, 's', shared);
    expect(voice).toHaveBeenCalledWith(silent, 'e', shared);
  });

  it('hands a unit that serves every stage the context itself', () => {
    const build = vi.fn(() => ({}));
    buildPlan(planOf(stubProvider('soniox', { build })), SPEAKS, { accounts: { soniox: { settings: 's', credentials: {} } } }, shared);
    expect(build.mock.calls[0][0 as never]).toBe(SPEAKS);
  });
});

describe('startComposite over a text unit and a speech unit: polish', () => {
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  /** A polisher whose requests are answered by hand, in any order. */
  function polisher() {
    const asked: Array<{ content: string; answer: (a: TextModelAnswer) => void }> = [];
    const transport: TextModelTransport = (_url, init) => new Promise<TextModelAnswer>((answer) => {
      const body = JSON.parse(init.body!) as { messages: Array<{ content: string }> };
      asked.push({ content: body.messages[body.messages.length - 1].content, answer });
    });
    const clock = createVirtualClock(0);
    const optimizer = new SpeechOptimizer({
      clock, signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
      target: { service: 'openai', model: 'gpt-test', reasoning: 'lowest', maxTokens: 64, transport },
    });
    const answer = async (i: number, text: string) => {
      asked[i].answer({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: text } }] }) });
      await settle();
    };
    const fail = async (i: number) => { asked[i].answer({ status: 500, text: async () => 'down' }); await settle(); };
    return { optimizer, asked, answer, fail, clock };
  }
  /** The leg's text events for a translation row, as they went up. */
  const row = (h: ReturnType<typeof leg>, ref: number) => h.rec.log
    .filter((e) => (e.kind === 'segmentText' || e.kind === 'segmentClosed') && (e.payload as { ref: number }).ref === ref)
    .map((e) => (e.kind === 'segmentClosed' ? 'closed' : e.payload));
  const spoken = (h: ReturnType<typeof leg>) => h.calls.filter((c) => c[0] === 'voice.speak' || c[0] === 'voice.endUtterance');

  it('holds the row open while it polishes, then gives it the polished words, with what it had before, closes it and speaks it once', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: '生の', stableLen: 2 });
    e.segmentText({ ref: 2, text: '生の訳です。', stableLen: 6 });
    e.segmentClosed({ ref: 2 });
    expect(p.asked.map((a) => a.content)).toEqual(['<translation>生の訳です。</translation>']);
    // Nothing of it is read while it polishes, and nothing of it is said to be stable: polish may rewrite all of it.
    expect(row(h, 2)).toEqual([{ ref: 2, text: '生の' }, { ref: 2, text: '生の訳です。' }, { ref: 2, text: '生の訳です。', polishing: true }]);
    expect(spoken(h)).toEqual([]);
    await p.answer(0, '磨いた訳です。');
    expect(row(h, 2)).toEqual([
      { ref: 2, text: '生の' }, { ref: 2, text: '生の訳です。' }, { ref: 2, text: '生の訳です。', polishing: true },
      { ref: 2, text: '磨いた訳です。', polishing: false, polishedFrom: '生の訳です。' },
      'closed',
    ]);
    expect(spoken(h)).toEqual([
      ['voice.speak', 'speaker', 2, '磨いた訳です。', [0, 7], 'ja', undefined],
      ['voice.endUtterance', 'speaker', 2],
    ]);
  });

  it('closes the row as it came when polish changes nothing, fails or runs out of time, and speaks what was translated', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '同じです。');
    translate(h.emit(), 4, '失敗します。');
    translate(h.emit(), 6, '遅いです。');
    await p.answer(0, '同じです。');
    await p.fail(1);
    p.clock.advance(5_000);
    await settle();
    for (const [ref, text] of [[2, '同じです。'], [4, '失敗します。'], [6, '遅いです。']] as const) {
      expect(row(h, ref)).toEqual([{ ref, text }, { ref, text, polishing: true }, 'closed']);
    }
    expect(only(h.calls, 'voice.speak').map((c) => c[3])).toEqual(['同じです。', '失敗します。', '遅いです。']);
  });

  it('keeps the space around a translation it polishes, and counts words kept but for that space as kept', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, ' It is raw.');
    translate(h.emit(), 4, ' It is the same.');
    await p.answer(0, 'It is polished.');
    await p.answer(1, 'It is the same.');
    expect(row(h, 2).slice(-2)).toEqual([{ ref: 2, text: ' It is polished.', polishing: false, polishedFrom: ' It is raw.' }, 'closed']);
    expect(row(h, 4)).toEqual([{ ref: 4, text: ' It is the same.' }, { ref: 4, text: ' It is the same.', polishing: true }, 'closed']);
    expect(only(h.calls, 'voice.speak').map((c) => [c[2], c[3], c[4]])).toEqual([[2, ' It is polished.', [0, 16]], [4, ' It is the same.', [0, 16]]]);
  });

  it('speaks sentences in their order: one polished early waits for the one before it, then both go', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '一つ目。');
    translate(h.emit(), 4, '二つ目。');
    await p.answer(1, '二番目。');
    // The second row is done and closes; its speech waits for the first.
    expect(last(row(h, 4))).toBe('closed');
    expect(spoken(h)).toEqual([]);
    await p.answer(0, '一番目。');
    expect(only(h.calls, 'voice.speak').map((c) => [c[2], c[3]])).toEqual([[2, '一番目。'], [4, '二番目。']]);
  });

  it('polishes only what was said to be stable; the rest stays as it came, and is not read', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: '生の訳です。続き', stableLen: 6 });
    e.segmentClosed({ ref: 2 });
    expect(p.asked.map((a) => a.content)).toEqual(['<translation>生の訳です。</translation>']);
    await p.answer(0, '磨いた訳。');
    expect(last(row(h, 2), 2)).toEqual({ ref: 2, text: '磨いた訳。続き', polishing: false, polishedFrom: '生の訳です。続き' });
    expect(only(h.calls, 'voice.speak').map((c) => c[3])).toEqual(['磨いた訳。']);
  });

  it('closes a row with nothing stable at once, asks nothing and ends its utterance', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: 'まだ', stableLen: 0 });
    e.segmentClosed({ ref: 2 });
    expect(p.asked).toEqual([]);
    expect(row(h, 2)).toEqual([{ ref: 2, text: 'まだ' }, 'closed']);
    expect(spoken(h)).toEqual([['voice.endUtterance', 'speaker', 2]]);
  });

  /** A late stretch as Soniox says it: to be read, then in the closed row's whole text. */
  const later = (h: ReturnType<typeof leg>, ref: number, before: string, text: string) => {
    h.emit().lateSpeech!({ ref, text, span: [before.length, before.length + text.length], language: 'ja' });
    h.emit().segmentText({ ref, text: before + text, stableLen: before.length + text.length, language: 'ja' });
  };

  it('polishes the sentence again with words that come while it polishes, and speaks it once, whole', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '生の訳');
    later(h, 2, '生の訳', 'です。');
    expect(p.asked.map((a) => a.content)).toEqual(['<translation>生の訳</translation>', '<translation>生の訳です。</translation>']);
    // The first ask's answer is of half a sentence: not used.
    await p.answer(0, '半分。');
    expect(row(h, 2)).toEqual([{ ref: 2, text: '生の訳' }, { ref: 2, text: '生の訳', polishing: true }, { ref: 2, text: '生の訳です。', polishing: true, language: 'ja' }]);
    await p.answer(1, '磨いた訳です。');
    expect(last(row(h, 2), 2)).toEqual({ ref: 2, text: '磨いた訳です。', polishing: false, polishedFrom: '生の訳です。' });
    expect(last(row(h, 2))).toBe('closed');
    expect(spoken(h)).toEqual([['voice.speak', 'speaker', 2, '磨いた訳です。', [0, 7], 'ja', undefined], ['voice.endUtterance', 'speaker', 2]]);
  });

  it('gives a sentence asked again only the time it had: at the first deadline all of it goes as it came', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '生の訳');
    p.clock.advance(4_000);
    later(h, 2, '生の訳', 'です。');
    await settle();
    p.clock.advance(1_000);
    await settle();
    expect(last(row(h, 2), 2)).toEqual({ ref: 2, text: '生の訳です。', polishing: true, language: 'ja' });
    expect(last(row(h, 2))).toBe('closed');
    expect(only(h.calls, 'voice.speak').map((c) => c[3])).toEqual(['生の訳です。']);
  });

  it('puts words that come after polish behind the polished ones, as they came, and reads them there', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '生の訳です。');
    await p.answer(0, 'もっと磨いた訳です。');
    later(h, 2, '生の訳です。', '追加。');
    expect(last(row(h, 2))).toEqual({ ref: 2, text: 'もっと磨いた訳です。追加。', polishedFrom: '生の訳です。追加。', language: 'ja' });
    later(h, 2, '生の訳です。追加。', '終。');
    expect(p.asked).toHaveLength(1);
    expect(only(h.calls, 'voice.speak').map((c) => [c[3], c[4]])).toEqual([['もっと磨いた訳です。', [0, 10]], ['追加。', [10, 13]], ['終。', [13, 15]]]);
    expect(last(spoken(h))).toEqual(['voice.endUtterance', 'speaker', 2]);
  });

  it('reads late words behind their own sentence when it still waits for the one before it', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '一つ目。');
    translate(h.emit(), 4, '二つ目');
    await p.answer(1, '二番目');
    later(h, 4, '二つ目', '。');
    expect(spoken(h)).toEqual([]);
    await p.answer(0, '一番目。');
    expect(only(h.calls, 'voice.speak').map((c) => [c[2], c[3]])).toEqual([[2, '一番目。'], [4, '二番目'], [4, '。']]);
  });

  it('takes who spoke a row said after it closed, with the words it shows, asking and reading nothing more', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '生の訳です。');
    h.emit().segmentText({ ref: 2, text: '生の訳です。', person: 'B' });
    expect(last(row(h, 2))).toEqual({ ref: 2, text: '生の訳です。', polishing: true, person: 'B' });
    await p.answer(0, '磨いた訳です。');
    h.emit().segmentText({ ref: 2, text: '生の訳です。', person: 'C' });
    expect(last(row(h, 2))).toEqual({ ref: 2, text: '磨いた訳です。', polishedFrom: '生の訳です。', person: 'C' });
    expect(p.asked).toHaveLength(1);
    expect(only(h.calls, 'voice.speak')).toHaveLength(1);
  });

  it('shows and reads nothing that comes late for a row after a Clear or a stop', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    const session = await h.starting;
    translate(h.emit(), 2, '一つ目');
    await p.answer(0, '一番目');
    translate(h.emit(), 4, '二つ目');
    h.emit().segmentOpened({ ref: 6, side: 'translation' });
    h.emit().segmentText({ ref: 6, text: '三つ目', stableLen: 3 });
    p.optimizer.cancelAll();
    h.emit().segmentClosed({ ref: 6 });
    const shown = [row(h, 2), row(h, 4)];
    later(h, 2, '一つ目', '。');
    later(h, 4, '二つ目', '。');
    later(h, 6, '三つ目', '。');
    expect([row(h, 2), row(h, 4)]).toEqual(shown);
    translate(h.emit(), 8, '四つ目');
    await p.answer(2, '四番目');
    await session.stop();
    later(h, 8, '四つ目', '。');
    expect(p.asked).toHaveLength(3);
    expect(only(h.calls, 'voice.speak').map((c) => c[3])).toEqual(['一番目', '四番目']);
  });

  it('on Clear, closes a row in polish without its polished words and speaks nothing of it; later rows polish again', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '消える訳。');
    p.optimizer.cancelAll();
    await settle();
    expect(row(h, 2)).toEqual([{ ref: 2, text: '消える訳。' }, { ref: 2, text: '消える訳。', polishing: true }, 'closed']);
    await p.answer(0, '磨いた。');
    translate(h.emit(), 4, '次の訳。');
    await p.answer(1, '次の磨いた訳。');
    expect(only(h.calls, 'voice.speak').map((c) => [c[2], c[3]])).toEqual([[4, '次の磨いた訳。']]);
  });

  it('on Clear, also drops a sentence polished early that waited for the one before it', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    translate(h.emit(), 2, '一つ目。');
    translate(h.emit(), 4, '二つ目。');
    await p.answer(1, '二番目。');
    p.optimizer.cancelAll();
    await settle();
    expect(only(h.calls, 'voice.speak')).toEqual([]);
    expect(last(row(h, 2))).toBe('closed');
  });

  it('closes a row that was open at a Clear as it is, polishes none of it and reads none of it; rows opened after polish again', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    await h.starting;
    const e = h.emit();
    e.segmentOpened({ ref: 2, side: 'translation' });
    e.segmentText({ ref: 2, text: '途中の', stableLen: 3 });
    p.optimizer.cancelAll();
    e.segmentText({ ref: 2, text: '途中の訳。', stableLen: 5 });
    e.segmentClosed({ ref: 2 });
    expect(p.asked).toEqual([]);
    expect(row(h, 2)).toEqual([{ ref: 2, text: '途中の' }, { ref: 2, text: '途中の訳。' }, 'closed']);
    expect(spoken(h)).toEqual([['voice.endUtterance', 'speaker', 2]]);
    translate(e, 4, '後の訳。');
    await p.answer(0, '後の磨いた訳。');
    expect(only(h.calls, 'voice.speak').map((c) => c[3])).toEqual(['後の磨いた訳。']);
  });

  it('on a stop, closes the rows still in polish as they came, in order, before it says it is over, and speaks none of them', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer });
    const session = await h.starting;
    translate(h.emit(), 4, '二つ目。');
    translate(h.emit(), 2, '一つ目。');
    await session.stop();
    await p.answer(0, '遅い。');
    const closes = h.rec.log.filter((e) => e.kind === 'segmentClosed').map((e) => (e.payload as { ref: number }).ref);
    expect(closes).toEqual([2, 4]);
    expect(h.rec.log.filter((e) => e.kind === 'segmentText' && 'polishedFrom' in (e.payload as object))).toEqual([]);
    expect(only(h.calls, 'voice.speak')).toEqual([]);
  });

  it('polishes a leg that does not speak too: its row takes the polished words, and no voice is started', async () => {
    const p = polisher();
    const h = leg({ speechOptimizer: p.optimizer, context: { ...SPEAKS, speech: false } });
    await h.starting;
    translate(h.emit(), 2, '生の訳です。');
    await p.answer(0, '磨いた訳です。');
    expect(row(h, 2).slice(-2)).toEqual([{ ref: 2, text: '磨いた訳です。', polishing: false, polishedFrom: '生の訳です。' }, 'closed']);
    expect(spoken(h)).toEqual([]);
  });
});

describe.each([
  { polished: false, title: '' },
  { polished: true, title: ', with every translation polished' },
])('startComposite over a text unit and a speech unit: conformance$title', ({ polished }) => {
  /** One scenario's units: fresh stubs, the text unit's start held until the scenario opens it. */
  interface Scenario { plan: RunPlan; text: ReturnType<typeof stubTextUnit>; voice: ReturnType<typeof stubSpeechUnit>; optimizer?: SpeechOptimizer }
  let now: Scenario;
  const events = () => now.text.starts[now.text.starts.length - 1].events;
  /** The text session's own ending: once it has said so, or was stopped, the stub text unit says nothing more. */
  let over = false;
  /** The text unit's segment counter: an exchange after a reconnect goes on from it. */
  let ref = 0;
  const say = (emit: (e: AdapterEvents) => void) => { if (!over) emit(events()); };
  /** A polisher that answers each translation at once, with words of another length. */
  const optimizer = () => new SpeechOptimizer({
    clock: createVirtualClock(0), signal: new AbortController().signal, direction: { source: 'en', target: 'ja' },
    target: {
      service: 'openai', model: 'gpt-test', reasoning: 'lowest', maxTokens: 64,
      transport: async () => ({ status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'やあ。' } }] }) }),
    },
  });
  const harness: AdapterHarness<Scenario, undefined> = {
    adapter: {
      start: (request, sink) => startComposite(request.config.plan, {
        ...request, config: new Map(), credentials: () => undefined,
        ...(request.config.optimizer ? { speechOptimizer: request.config.optimizer } : {}),
      } as PlanRequest, sink),
    },
    config: () => {
      over = false;
      ref = 0;
      const text = stubTextUnit([], { held: true, session: { stop: async () => { over = true; }, networkRestored: () => {} } });
      const voice = stubSpeechUnit([], { answers: true });
      now = { plan: textAndSpeechPlan(text.planned, voice.planned), text, voice, ...(polished ? { optimizer: optimizer() } : {}) };
      return now;
    },
    credentials: undefined,
    opening: () => [{ run: () => now.text.starts[0].open() }],
    exchange: [
      { run: () => say((e) => {
        const source = ++ref;
        const translation = ++ref;
        e.segmentOpened({ ref: source, side: 'source' });
        e.segmentText({ ref: source, text: 'Hello.' });
        e.segmentClosed({ ref: source });
        e.segmentOpened({ ref: translation, side: 'translation' });
        e.segmentText({ ref: translation, text: 'こんにちは。', stableLen: 3 });
        e.segmentText({ ref: translation, text: 'こんにちは。', stableLen: 6 });
        e.segmentClosed({ ref: translation });
      }) },
      // A polished row is read once, whole, when its answer lands.
      ...(polished ? [{ flush: true } as const] : []),
      // The voice's fill-in, where the leg speaks.
      { run: () => {
        if (over) return;
        const ranges: Array<{ index: number; range: [number, number] }> = polished ? [{ index: 0, range: [0, 3] }] : [{ index: 0, range: [0, 2] }, { index: 1, range: [3, 6] }];
        now.voice.voices[0]?.events.speechRanges({ ref, ranges });
      } },
    ],
    serverClose: [{ run: () => say((e) => { over = true; e.closed({ reason: 'server' }); }) }],
    refuse: [{ run: () => now.text.starts[0].refuse(new AdapterStartError('Refused.', 'invalid_key')) }],
    reconnect: [{ run: () => say((e) => { e.reconnecting({ attempt: 1 }); e.reconnected(); }) }],
  };

  it('runs every scenario but typed text', () => {
    expect(scenarioNames(harness)).toEqual(['open-stop', 'speech-off', 'abort-while-opening', 'refused-while-opening', 'manual-end', 'manual-cancel', 'server-close', 'reconnect']);
  });

  it.each(scenarioNames(harness))('%s', async (name) => {
    const report = await runScenario(harness, name);
    expect(report.violations).toEqual([]);
    expect(report.problems).toEqual([]);
  });

  it('the exchange is spoken: the scenario that speaks emits audio for the translation', async () => {
    const rec = recordEvents();
    const scenario = harness.config(SPEAKS, 'open-stop');
    const starting = harness.adapter.start({ context: SPEAKS, config: scenario, credentials: undefined, clock: createVirtualClock(0), signal: new AbortController().signal }, rec.events);
    scenario.text.starts[0].open();
    const session: AdapterSession = await starting;
    for (const step of harness.exchange) {
      if ('run' in step) await step.run({ session, clock: createVirtualClock(0), log: [] });
      else if ('flush' in step) await flush();
    }
    expect(rec.log.filter((e) => e.kind === 'audio')).toHaveLength(polished ? 1 : 2);
    expect(rec.log.filter((e) => e.kind === 'speechRanges')).toHaveLength(1);
    if (polished) expect(last(rec.log.filter((e) => e.kind === 'segmentText'))?.payload).toMatchObject({ text: 'やあ。', polishedFrom: 'こんにちは。' });
  });
});
