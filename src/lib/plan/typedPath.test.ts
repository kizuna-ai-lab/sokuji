// src/lib/plan/typedPath.test.ts
import { describe, expect, it, vi } from 'vitest';
import type { EnginePacing, SessionContext } from '../contract/adapter';
import { createVirtualClock } from '../contract/clock';
import { eventsFrom } from '../contract/events';
import type { SourceSnapshot, TranslationEvents } from '../contract/translation';
import { stubSpeechUnit, stubTextSession, stubTranslationUnit, type StubCalls } from './testing';
import { TypedPath, withTyped } from './typedPath';
import type { PlanConfigs, PlannedUnit, PlanRequest } from './types';

const SPEAKS: SessionContext = { direction: { source: 'en', target: 'es' }, speech: true, turns: 'auto' };
const SILENT: SessionContext = { ...SPEAKS, speech: false };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const only = (calls: StubCalls, what: string) => calls.filter(([c]) => c === what);
const last = <T>(list: readonly T[]): T => list[list.length - 1];

interface Options {
  context?: SessionContext;
  /** The stub translation unit's options; `false`: no translation (Translate off). */
  translation?: Parameters<typeof stubTranslationUnit>[1] | false;
  /** Given: the path has a voice of its own, a stub speech unit with these options. */
  voice?: Parameters<typeof stubSpeechUnit>[1];
  pacing?: EnginePacing;
  /** The translation unit the path is given, made from the stub's (a start that misbehaves). */
  translationUnit?: (stub: PlannedUnit) => PlannedUnit;
  /** The voice unit the path is given, made from the stub's. */
  voiceUnit?: (stub: PlannedUnit) => PlannedUnit;
}

/** A typed path of the speaker leg over stub units; `sunk` lists every event it hands the leg, as `[name, payload]`. */
function typed(o: Options = {}) {
  const calls: StubCalls = [];
  const translation = stubTranslationUnit(calls, o.translation || {});
  const voice = stubSpeechUnit(calls, o.voice);
  const translationUnit = o.translationUnit?.(translation.planned) ?? translation.planned;
  const voiceUnit = o.voiceUnit?.(voice.planned) ?? voice.planned;
  const kind = (unit: PlannedUnit) => (unit === translationUnit ? 'translation' : 'voice');
  const config: PlanConfigs = new Map<PlannedUnit, unknown>([[translationUnit, { unit: 'translation' }], [voiceUnit, { unit: 'voice' }]]);
  const controller = new AbortController();
  const request: PlanRequest = { context: o.context ?? SPEAKS, config, credentials: (unit) => ({ key: kind(unit) }), clock: createVirtualClock(0), signal: controller.signal, ...(o.pacing ? { pacing: o.pacing } : {}) };
  const sunk: Array<[string, unknown]> = [];
  const sink = eventsFrom((e) => { sunk.push([e.kind, e.payload]); });
  const path = new TypedPath({
    leg: 'speaker',
    request,
    sink,
    ...(o.translation === false ? {} : { translation: translationUnit }),
    ...(o.voice ? { speech: voiceUnit } : {}),
  });
  return { calls, translation, voice, request, controller, sunk, path, said: () => sunk.map(([name]) => name) };
}

/** A translation segment said whole and closed, by the typed translation. */
function translate(events: TranslationEvents, ref: number, origin: string, text: string) {
  events.translationOpened({ ref, origin });
  events.translationText({ ref, text, stableLen: text.length });
  events.translationClosed({ ref });
}

/** Runs `body` and says whether any rejection went unhandled meanwhile. */
async function unhandledDuring(body: () => Promise<void>): Promise<ReturnType<typeof vi.fn>> {
  const unhandled = vi.fn();
  process.on('unhandledRejection', unhandled);
  try {
    await body();
    await flush();
    await flush();
  } finally {
    process.off('unhandledRejection', unhandled);
  }
  return unhandled;
}

describe('TypedPath: the typed row', () => {
  it('Translate off: the typed text is a marked source row, nothing more', () => {
    const h = typed({ translation: false });
    h.path.append('hi');
    expect(h.sunk).toEqual([
      ['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }],
      ['segmentText', { ref: -1, text: 'hi' }],
      ['segmentClosed', { ref: -1, origin: 'typed-1' }],
    ]);
    expect(h.calls).toEqual([]);
  });

  it('shows the text as it was typed, and numbers each typed text down from -1, typed-1 up', () => {
    const h = typed({ translation: false });
    h.path.append(' hi ');
    h.path.append('yo');
    expect(h.sunk).toEqual([
      ['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }],
      ['segmentText', { ref: -1, text: ' hi ' }],
      ['segmentClosed', { ref: -1, origin: 'typed-1' }],
      ['segmentOpened', { ref: -2, side: 'source', origin: 'typed-2', typed: true }],
      ['segmentText', { ref: -2, text: 'yo' }],
      ['segmentClosed', { ref: -2, origin: 'typed-2' }],
    ]);
  });

  it('a typed text of nothing but blanks is nothing: no row, no translation, no voice, and no ref taken', async () => {
    const h = typed({ voice: {} });
    h.path.append('');
    h.path.append(' \n\t ');
    await flush();
    expect(h.sunk).toEqual([]);
    expect(h.calls).toEqual([]);
    h.path.append('hi');
    expect(h.sunk[0]).toEqual(['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }]);
  });
});

describe('TypedPath: its translation', () => {
  it('opens its translation on the first typed text, once, and hands it the text closed', async () => {
    const h = typed();
    expect(h.calls).toEqual([]);
    h.path.append(' hi ');
    h.path.append('yo');
    await flush();
    expect(only(h.calls, 'translation.start')).toHaveLength(1);
    expect(h.translation.sessions[0].sources).toEqual([
      { origin: 'typed-1', text: 'hi', stableLen: 2, closed: true },
      { origin: 'typed-2', text: 'yo', stableLen: 2, closed: true },
    ]);
    expect(h.translation.sessions[0].request.context.speech).toBe(false);
  });

  it("starts its translation with the unit's own config and credentials, in the leg's direction, on the run's clock and signal", () => {
    const h = typed();
    h.path.append('hi');
    const { request } = h.translation.sessions[0];
    expect(request).toMatchObject({ leg: 'speaker', config: { unit: 'translation' }, credentials: { key: 'translation' } });
    expect(request.context).toEqual(SILENT);
    expect(request.clock).toBe(h.request.clock);
    expect(request.signal).toBe(h.request.signal);
  });

  it('texts typed while the translation is opening are handed in order once it opens, each once', async () => {
    const h = typed({ translation: { held: true } });
    h.path.append('a');
    h.path.append('b');
    await flush();
    const [session] = h.translation.sessions;
    expect(session.sources).toEqual([]);
    session.open();
    await flush();
    expect(session.sources).toEqual([
      { origin: 'typed-1', text: 'a', stableLen: 1, closed: true },
      { origin: 'typed-2', text: 'b', stableLen: 1, closed: true },
    ]);
    // Once open, a typed text goes to it at once.
    h.path.append('c');
    expect(session.sources.map((s) => s.origin)).toEqual(['typed-1', 'typed-2', 'typed-3']);
    expect(only(h.calls, 'translation.start')).toHaveLength(1);
    expect(only(h.calls, 'translation.source').map(([, , origin]) => origin)).toEqual(['typed-1', 'typed-2', 'typed-3']);
  });

  it("its translations are the leg's rows under its own negative refs", async () => {
    const h = typed();
    h.path.append('hi');
    await flush();
    const { events } = h.translation.sessions[0];
    events.translationOpened({ ref: 7, origin: 'typed-1' });
    events.translationText({ ref: 7, text: 'hola', stableLen: 4 });
    events.translationClosed({ ref: 7 });
    expect(h.sunk.slice(3)).toEqual([
      ['segmentOpened', { ref: -2, side: 'translation', origin: 'typed-1' }],
      ['segmentText', { ref: -2, text: 'hola', stableLen: 4 }],
      ['segmentClosed', { ref: -2, origin: 'typed-1' }],
    ]);
  });

  it('one counter for its sources and its translations: the next typed text takes the next ref', async () => {
    const h = typed();
    h.path.append('hi');
    await flush();
    translate(h.translation.sessions[0].events, 1, 'typed-1', 'hola');
    h.path.append('yo');
    translate(h.translation.sessions[0].events, 2, 'typed-2', 'eh');
    const opened = h.sunk.filter(([name]) => name === 'segmentOpened').map(([, e]) => e);
    expect(opened).toEqual([
      { ref: -1, side: 'source', origin: 'typed-1', typed: true },
      { ref: -2, side: 'translation', origin: 'typed-1' },
      { ref: -3, side: 'source', origin: 'typed-2', typed: true },
      { ref: -4, side: 'translation', origin: 'typed-2' },
    ]);
  });

  it('a stated language passes on; text or a close of a ref it never opened is nobody\'s row', async () => {
    const h = typed();
    h.path.append('hi');
    await flush();
    const { events } = h.translation.sessions[0];
    events.translationText({ ref: 3, text: 'x', stableLen: 1 });
    events.translationClosed({ ref: 3 });
    events.translationOpened({ ref: 4, origin: 'typed-1' });
    events.translationText({ ref: 4, text: 'hola', stableLen: 4, language: 'es' });
    expect(h.sunk.slice(3)).toEqual([
      ['segmentOpened', { ref: -2, side: 'translation', origin: 'typed-1' }],
      ['segmentText', { ref: -2, text: 'hola', stableLen: 4, language: 'es' }],
    ]);
  });

  it("what its translation says of itself reaches the leg, named the translation stage (and its degradation, the unit's provider)", async () => {
    const h = typed();
    h.path.append('hi');
    await flush();
    const { events } = h.translation.sessions[0];
    events.degraded({ code: 'translation_failed', message: 'one stretch' });
    events.loading({ stage: 'model', done: 1, total: 2 });
    events.frame({ direction: 'in', type: 'bing.answer' });
    expect(h.sunk.slice(3)).toEqual([
      ['degraded', { code: 'translation_failed', message: 'one stretch', runStage: 'translation', provider: 'stub_translation' }],
      ['loading', { stage: 'model', done: 1, total: 2, runStage: 'translation' }],
      ['frame', { direction: 'in', type: 'bing.answer', runStage: 'translation' }],
    ]);
  });
});

describe('TypedPath: a voice of its own', () => {
  it('with a voice of its own, reads its translations into the target and its audio goes to the leg', async () => {
    const pacing: EnginePacing = { speedFor: () => 1 };
    const h = typed({ voice: { answers: true }, pacing });
    h.path.append('hi');
    await flush();
    translate(h.translation.sessions[0].events, 7, 'typed-1', 'hola');
    expect(h.calls).toContainEqual(['voice.speak', 'speaker', -2, 'hola', [0, 4], 'es', undefined]);
    expect(h.calls).toContainEqual(['voice.endUtterance', 'speaker', -2]);
    expect(h.sunk).toContainEqual(['audio', expect.objectContaining({ ref: -2, range: [0, 4] })]);
    const { request } = h.voice.voices[0];
    expect(request).toMatchObject({ leg: 'speaker', context: SPEAKS, config: { unit: 'voice' }, credentials: { key: 'voice' } });
    expect(request.clock).toBe(h.request.clock);
    expect(request.pacing).toBe(pacing);
    expect(request.counts).toBeInstanceOf(Map);
    // The voice opens first, without waiting, then the translation.
    expect(h.calls.slice(0, 3).map(([c]) => c)).toEqual(['voice.start', 'voice.open', 'translation.start']);
  });

  it("reads only text in the leg's target language", async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    await flush();
    const { events } = h.translation.sessions[0];
    events.translationOpened({ ref: 1, origin: 'typed-1' });
    events.translationText({ ref: 1, text: 'salut', stableLen: 5, language: 'fr' });
    events.translationClosed({ ref: 1 });
    expect(only(h.calls, 'voice.speak')).toEqual([]);
  });

  it('opens one voice, shared by every typed text, and hands no pacing when the request has none', async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    h.path.append('yo');
    await flush();
    expect(only(h.calls, 'voice.start')).toHaveLength(1);
    expect(h.voice.voices[0].request).not.toHaveProperty('pacing');
  });

  it("what its voice says reaches the leg, named the speech stage (and its degradation, the voice's provider)", async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    await flush();
    const { events } = h.voice.voices[0];
    events.speechRanges({ ref: -2, ranges: [{ index: 0, range: [0, 2] }] });
    events.degraded({ code: 'tts_degraded', message: 'slow' });
    events.frame({ direction: 'out', type: 'edge.say' });
    expect(h.sunk.slice(3)).toEqual([
      ['speechRanges', { ref: -2, ranges: [{ index: 0, range: [0, 2] }] }],
      ['degraded', { code: 'tts_degraded', message: 'slow', runStage: 'speech', provider: 'stub_voice' }],
      ['frame', { direction: 'out', type: 'edge.say', runStage: 'speech' }],
    ]);
  });

  it('a voice that says it is degraded is kept: the next typed text speaks through the same voice', async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    await flush();
    h.voice.voices[0].events.degraded({ code: 'tts_degraded', message: 'one utterance lost' });
    expect(last(h.sunk)).toEqual(['degraded', { code: 'tts_degraded', message: 'one utterance lost', runStage: 'speech', provider: 'stub_voice' }]);
    h.path.append('yo');
    translate(h.translation.sessions[0].events, 1, 'typed-2', 'eh');
    expect(h.calls).toContainEqual(['voice.speak', 'speaker', -3, 'eh', [0, 2], 'es', undefined]);
    expect(only(h.calls, 'voice.start')).toHaveLength(1);
    expect(only(h.calls, 'voice.close')).toEqual([]);
  });

  it('opens no voice when the leg does not speak', async () => {
    const h = typed({ voice: {}, context: SILENT });
    h.path.append('hi');
    await flush();
    translate(h.translation.sessions[0].events, 1, 'typed-1', 'hola');
    expect(only(h.calls, 'voice.start')).toEqual([]);
  });

  it('opens no voice when there is nothing to translate (Translate off)', () => {
    const h = typed({ voice: {}, translation: false });
    h.path.append('hi');
    expect(h.calls).toEqual([]);
  });

  it('a speech switch set before the voice opens is applied when it does', () => {
    const h = typed({ voice: {} });
    h.path.setSpeech(false);
    expect(h.calls).toEqual([]);
    h.path.append('hi');
    expect(h.calls).toContainEqual(['voice.setOn', 'speaker', false]);
    h.path.setSpeech(true);
    expect(last(h.calls)).toEqual(['voice.setOn', 'speaker', true]);
  });

  it('a voice that cannot start is said once per failure, the typed text is still translated, and the next text tries again', async () => {
    const h = typed({ voice: { fails: new Error('no voice') } });
    h.path.append('hi');
    await flush();
    expect(h.sunk).toContainEqual(['degraded', expect.objectContaining({ code: 'tts_degraded', message: "Typed text's speech could not start: no voice", runStage: 'speech', provider: 'stub_voice' })]);
    expect(h.sunk.filter(([name]) => name === 'degraded')).toHaveLength(1);
    expect(h.translation.sessions[0].sources).toHaveLength(1);
    h.path.append('yo');
    expect(only(h.calls, 'voice.start')).toHaveLength(2);
    expect(h.sunk.filter(([name]) => name === 'degraded')).toHaveLength(2);
    expect(h.translation.sessions[0].sources).toHaveLength(2);
    expect(h.said()).not.toContain('failed');
  });

  it('a voice whose open rejects (outside the contract) is closed and said once, and the next typed text starts a new one', async () => {
    const h = typed({ voice: { openFails: new Error('offline') } });
    h.path.append('hi');
    await flush();
    expect(h.calls).toContainEqual(['voice.close', 'speaker']);
    expect(h.sunk.filter(([name]) => name === 'degraded')).toEqual([['degraded', expect.objectContaining({ code: 'tts_degraded', message: "Typed text's speech could not open: offline", runStage: 'speech' })]]);
    h.path.append('yo');
    expect(only(h.calls, 'voice.start')).toHaveLength(2);
    await flush();
    expect(h.sunk.filter(([name]) => name === 'degraded')).toHaveLength(2);
  });

  it('a new voice reads the rows that follow; what the lost one says after is not heard', async () => {
    const h = typed({ voice: { openFails: new Error('offline') } });
    h.path.append('hi');
    await flush();
    const [lost] = h.voice.voices;
    h.path.append('yo');
    expect(h.voice.voices).toHaveLength(2);
    expect(h.voice.voices[1].request.counts).not.toBe(lost.request.counts);
    const before = h.sunk.length;
    lost.audio(-1, [0, 2]);
    lost.events.degraded({ code: 'tts_degraded', message: 'late' });
    expect(h.sunk).toHaveLength(before);
    translate(h.translation.sessions[0].events, 1, 'typed-2', 'eh');
    expect(h.calls).toContainEqual(['voice.speak', 'speaker', -3, 'eh', [0, 2], 'es', undefined]);
    h.voice.voices[1].audio(-3, [0, 2]);
    expect(last(h.sunk)).toEqual(['audio', expect.objectContaining({ ref: -3 })]);
  });

  it('a speech switch set while no voice is open is applied to the next one', async () => {
    const h = typed({ voice: { openFails: new Error('offline') } });
    h.path.append('hi');
    await flush();
    h.path.setSpeech(false);
    h.path.append('yo');
    expect(h.calls.filter(([c]) => c === 'voice.start' || c === 'voice.setOn').slice(-2)).toEqual([['voice.start', 'speaker'], ['voice.setOn', 'speaker', false]]);
  });
});

describe('TypedPath: failure is degraded, never failed', () => {
  it('a failed translation is degraded, not failed, and the next text opens a new one', async () => {
    const h = typed();
    h.path.append('hi');
    await flush();
    h.translation.sessions[0].events.failed({ message: 'boom' });
    expect(h.sunk).toContainEqual(['degraded', expect.objectContaining({ code: 'typed_text_failed', message: 'boom', runStage: 'translation', provider: 'stub_translation' })]);
    expect(h.sunk.some(([name]) => name === 'failed')).toBe(false);
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
    h.path.append('again');
    expect(only(h.calls, 'translation.start')).toHaveLength(2);
    await flush();
    expect(h.translation.sessions[1].sources).toEqual([{ origin: 'typed-2', text: 'again', stableLen: 5, closed: true }]);
  });

  it('a failed translation says nothing more, and the rows it left open are closed as they stand', async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    await flush();
    const { events } = h.translation.sessions[0];
    events.translationOpened({ ref: 1, origin: 'typed-1' });
    events.translationText({ ref: 1, text: 'hola', stableLen: 4 });
    events.failed({ message: 'boom' });
    events.translationText({ ref: 1, text: 'hola amigo', stableLen: 10 });
    events.translationClosed({ ref: 1 });
    events.degraded({ code: 'translation_failed', message: 'late' });
    expect(h.sunk.slice(3)).toEqual([
      ['segmentOpened', { ref: -2, side: 'translation', origin: 'typed-1' }],
      ['segmentText', { ref: -2, text: 'hola', stableLen: 4 }],
      ['segmentClosed', { ref: -2, origin: 'typed-1' }],
      ['degraded', expect.objectContaining({ code: 'typed_text_failed', runStage: 'translation' })],
    ]);
    // The voice ends the row's utterance; it goes on for the next typed text.
    expect(h.calls).toContainEqual(['voice.endUtterance', 'speaker', -2]);
    expect(h.calls).not.toContainEqual(['voice.close', 'speaker']);
  });

  it('a translation that cannot open is degraded and its row still stands', async () => {
    const h = typed({ translation: { openFails: new Error('no key') } });
    h.path.append('hi');
    await flush();
    expect(h.sunk).toEqual([
      ['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }],
      ['segmentText', { ref: -1, text: 'hi' }],
      ['segmentClosed', { ref: -1, origin: 'typed-1' }],
      ['degraded', expect.objectContaining({ code: 'typed_text_failed', message: expect.stringContaining('no key'), runStage: 'translation' })],
    ]);
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
    expect(h.translation.sessions[0].sources).toEqual([]);
    h.path.append('again');
    expect(only(h.calls, 'translation.start')).toHaveLength(2);
  });

  it('a translation unit that cannot start is degraded, and the next text tries again', () => {
    const h = typed({ translation: { fails: new Error('bad config') } });
    h.path.append('hi');
    expect(last(h.sunk)).toEqual(['degraded', expect.objectContaining({ code: 'typed_text_failed', message: expect.stringContaining('bad config'), runStage: 'translation' })]);
    h.path.append('again');
    expect(only(h.calls, 'translation.start')).toHaveLength(2);
    expect(h.said()).not.toContain('failed');
  });

  it('texts waiting for a translation that then cannot open are not handed to the next one', async () => {
    const h = typed({ translation: { held: true } });
    h.path.append('a');
    h.path.append('b');
    h.translation.sessions[0].refuse(new Error('offline'));
    await flush();
    expect(h.sunk.filter(([name]) => name === 'degraded')).toHaveLength(1);
    h.path.append('c');
    h.translation.sessions[1].open();
    await flush();
    expect(h.translation.sessions[1].sources.map((s) => s.origin)).toEqual(['typed-3']);
  });

  it('a source the translation throws on while waiting ones are handed is a lost translation: the rest wait for no one', async () => {
    const handed: string[] = [];
    const source = (s: SourceSnapshot) => {
      handed.push(s.origin);
      if (s.origin === 'typed-1') throw new Error('bad source');
    };
    const h = typed({ translation: { held: true, session: { source } } });
    h.path.append('a');
    h.path.append('b');
    h.translation.sessions[0].open();
    await flush();
    expect(handed).toEqual(['typed-1']);
    expect(h.sunk.filter(([name]) => name === 'degraded')).toEqual([['degraded', expect.objectContaining({ code: 'typed_text_failed', message: 'bad source', runStage: 'translation' })]]);
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
    h.path.append('c');
    h.translation.sessions[1].open();
    await flush();
    expect(handed).toEqual(['typed-1', 'typed-3']);
  });

  it('a source the open translation throws on is a lost translation, said at once, and the next text tries again', async () => {
    const handed: string[] = [];
    const source = (s: SourceSnapshot) => {
      handed.push(s.origin);
      if (s.origin === 'typed-2') throw new Error('bad source');
    };
    const h = typed({ translation: { session: { source } } });
    h.path.append('a');
    await flush();
    h.path.append('b');
    expect(last(h.sunk)).toEqual(['degraded', expect.objectContaining({ code: 'typed_text_failed', message: 'bad source', runStage: 'translation' })]);
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
    h.path.append('c');
    await flush();
    expect(only(h.calls, 'translation.start')).toHaveLength(2);
    expect(handed).toEqual(['typed-1', 'typed-2', 'typed-3']);
    expect(h.said()).not.toContain('failed');
  });

  it('a translation that says failed as it starts is stopped, said once, never opened, and the next text tries again', async () => {
    const atOnce = (stub: PlannedUnit): PlannedUnit => ({
      ...stub,
      unit: {
        ...stub.unit,
        startTranslation: (request, events) => {
          const session = stub.unit.startTranslation!(request, events);
          events.failed({ message: 'refused at once' });
          return session;
        },
      },
    });
    const h = typed({ translationUnit: atOnce });
    h.path.append('hi');
    await flush();
    expect(h.sunk.filter(([name]) => name === 'degraded')).toEqual([['degraded', expect.objectContaining({ code: 'typed_text_failed', message: 'refused at once', runStage: 'translation' })]]);
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
    expect(only(h.calls, 'translation.open')).toEqual([]);
    expect(h.translation.sessions[0].sources).toEqual([]);
    h.path.append('again');
    expect(only(h.calls, 'translation.start')).toHaveLength(2);
  });

  it('a translation that fails while it opens hands nothing when its open resolves late; the next text opens a new one', async () => {
    const h = typed({ translation: { held: true } });
    h.path.append('a');
    h.translation.sessions[0].events.failed({ message: 'boom' });
    const after = h.sunk.length;
    h.translation.sessions[0].open();
    await flush();
    expect(h.translation.sessions[0].sources).toEqual([]);
    expect(h.sunk).toHaveLength(after);
    h.path.append('b');
    h.translation.sessions[1].open();
    await flush();
    expect(h.translation.sessions[1].sources.map((s) => s.origin)).toEqual(['typed-2']);
  });

  it('a run cancelled while its translation opens says nothing of it', async () => {
    const h = typed({ translation: { held: true } });
    h.path.append('hi');
    const reason = new Error('the run ended');
    h.controller.abort(reason);
    h.translation.sessions[0].refuse(reason);
    await flush();
    expect(h.said()).toEqual(['segmentOpened', 'segmentText', 'segmentClosed']);
  });
});

describe('TypedPath: stopping', () => {
  it('stopped while its translation opens: nothing after the stop, nothing unhandled', async () => {
    const h = typed({ translation: { held: true } });
    const unhandled = await unhandledDuring(async () => {
      h.path.append('hi');
      const before = h.sunk.length;
      await h.path.stop();
      expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
      h.translation.sessions[0].open();
      await flush();
      h.path.append('late');
      expect(h.sunk).toHaveLength(before);
    });
    expect(unhandled).not.toHaveBeenCalled();
    expect(h.translation.sessions[0].sources).toEqual([]);
  });

  it('stopped while its translation opens, which then refuses: nothing after the stop, nothing unhandled', async () => {
    const h = typed({ translation: { held: true } });
    const unhandled = await unhandledDuring(async () => {
      h.path.append('hi');
      const before = h.sunk.length;
      await h.path.stop();
      h.translation.sessions[0].refuse(new Error('offline'));
      await flush();
      expect(h.sunk).toHaveLength(before);
    });
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('stops its translation and closes its voice, both before the first await; nothing they say after reaches the leg', async () => {
    const h = typed({ voice: {} });
    h.path.append('hi');
    await flush();
    const before = h.sunk.length;
    const stopping = h.path.stop();
    expect(h.calls.slice(-2)).toEqual([['translation.stop', 'speaker'], ['voice.close', 'speaker']]);
    await stopping;
    translate(h.translation.sessions[0].events, 1, 'typed-1', 'hola');
    h.translation.sessions[0].events.failed({ message: 'late' });
    h.voice.voices[0].audio(-2, [0, 4]);
    h.voice.voices[0].events.degraded({ code: 'tts_degraded', message: 'late' });
    h.path.setSpeech(false);
    expect(h.sunk).toHaveLength(before);
    expect(only(h.calls, 'voice.speak')).toEqual([]);
    expect(only(h.calls, 'voice.setOn')).toEqual([]);
  });

  it('a voice whose open rejects after the stop says nothing and is not closed twice; nothing unhandled', async () => {
    let refuse: (error: unknown) => void = () => {};
    const heldOpen = (stub: PlannedUnit): PlannedUnit => ({
      ...stub,
      unit: {
        ...stub.unit,
        startSpeech: (request, events) => {
          const voice = stub.unit.startSpeech!(request, events);
          return { ...voice, open: () => { void voice.open(); return new Promise<void>((_resolve, reject) => { refuse = reject; }); } };
        },
      },
    });
    const h = typed({ voice: {}, voiceUnit: heldOpen });
    const unhandled = await unhandledDuring(async () => {
      h.path.append('hi');
      await h.path.stop();
      const before = h.sunk.length;
      refuse(new Error('late'));
      await flush();
      expect(h.sunk).toHaveLength(before);
    });
    expect(unhandled).not.toHaveBeenCalled();
    expect(only(h.calls, 'voice.close')).toHaveLength(1);
  });

  it('a stop never rejects, whatever its units throw', async () => {
    const h = typed({ voice: { closeFails: new Error('stuck') }, translation: { session: { stop: () => Promise.reject(new Error('gone')) } } });
    h.path.append('hi');
    await flush();
    await expect(h.path.stop()).resolves.toBeUndefined();
  });

  it('a stop before any typed text stops nothing', async () => {
    const h = typed({ voice: {} });
    await h.path.stop();
    expect(h.calls).toEqual([]);
  });
});

describe('withTyped', () => {
  it('withTyped sends typed text to the path, the switch to both, and stops both', async () => {
    const h = typed({ voice: {} });
    const setSpeech = (on: boolean) => { h.calls.push(['text.setSpeech', on]); };
    const text = stubTextSession(h.calls, { session: { setSpeech } });
    const session = withTyped(text, h.path);
    session.appendText('hi');
    expect(h.calls).not.toContainEqual(['text.appendText', 'hi']);
    expect(h.sunk[0]).toEqual(['segmentOpened', { ref: -1, side: 'source', origin: 'typed-1', typed: true }]);
    session.setSpeech!(false);
    expect(h.calls.slice(-2)).toEqual([['text.setSpeech', false], ['voice.setOn', 'speaker', false]]);
    const stopping = session.stop();
    expect(h.calls.slice(-3)).toEqual([['text.stop'], ['translation.stop', 'speaker'], ['voice.close', 'speaker']]);
    await stopping;
    session.appendText('late');
    expect(h.sunk).toHaveLength(3);
  });

  it("passes the session's own members through", () => {
    const h = typed();
    const networkRestored = () => { h.calls.push(['text.networkRestored']); };
    const agentText = (said: string, end: boolean) => { h.calls.push(['text.agentText', said, end]); return true; };
    const text = stubTextSession(h.calls, { session: { networkRestored, agentText } });
    const session = withTyped(text, h.path);
    const pcm = new Int16Array(2);
    session.appendAudio(pcm);
    session.beginTurn();
    session.endTurn();
    session.cancelTurn();
    session.networkRestored!();
    expect(session.agentText!('hello', true)).toBe(true);
    expect(session.info).toBe(text.info);
    expect(h.calls).toEqual([['text.appendAudio', pcm], ['text.beginTurn'], ['text.endTurn'], ['text.cancelTurn'], ['text.networkRestored'], ['text.agentText', 'hello', true]]);
  });

  it('leaves out what the session leaves out, and switches the path alone when the session has no switch', () => {
    const h = typed({ voice: {} });
    const session = withTyped(stubTextSession(h.calls), h.path);
    expect(session.networkRestored).toBeUndefined();
    expect(session.agentText).toBeUndefined();
    session.appendText('hi');
    session.setSpeech!(false);
    expect(last(h.calls)).toEqual(['voice.setOn', 'speaker', false]);
  });

  it("a session whose stop rejects still stops the path, and rejects with the session's error", async () => {
    const h = typed();
    const text = stubTextSession(h.calls, { session: { stop: () => Promise.reject(new Error('socket')) } });
    const session = withTyped(text, h.path);
    session.appendText('hi');
    await expect(session.stop()).rejects.toThrow('socket');
    expect(h.calls).toContainEqual(['translation.stop', 'speaker']);
  });
});
