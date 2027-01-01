import { describe, expect, it } from 'vitest';
import { createVirtualClock } from '../../lib/contract/clock';
import type { AdapterSession, Punctuator, SessionContext } from '../../lib/contract/adapter';
import { checkConformance, recordConformance, type ConformanceLog } from '../../lib/contract/conformance';
import type { AdapterEvent } from '../../lib/contract/events';
import { createSegmentCut } from '../../lib/history/capture/cut';
import { createLocalNativeAdapter, VAD_INIT_TIMEOUT_MS } from './adapter';
import type { LocalNativeConfig } from './config';
import { createFakeNativeEngines, createFakeNativeHost } from './fakeEngines';
import type { LocalNativeEngines } from './engines';
import type { NativeHost } from '../../lib/local-inference/native/nativeModels';

const silent: SessionContext = { direction: { source: 'ja', target: 'en' }, speech: false, turns: 'auto' };
const speaking: SessionContext = { ...silent, speech: true };

const TTS = { modelId: 'tts-a', device: 'auto' as const, speed: 1, voice: '', capability: { builtin: 'named' as const, custom: 'none' as const }, leg: 'speaker' as const };
function config(over: Partial<LocalNativeConfig> = {}): LocalNativeConfig {
  return {
    asr: { modelId: 'asr-a', device: 'auto' },
    vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4 },
    limit: { maxSpeechSeconds: 19 },
    translation: { modelId: 'mt-a', device: 'auto', instructions: 'Translate ja to en.', wrapTranscript: true },
    asrFirst: true,
    host: createFakeNativeHost(),
    ...over,
  };
}

/** Lets every pending promise continuation run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** `host`, when given, replaces the config's: the session reads its host from its config (#578 ruling 18). `punctuate`: the runner's punctuator. */
function begin(c = config(), context = silent, host?: NativeHost, signal = new AbortController().signal, punctuate?: Punctuator) {
  const fakes = createFakeNativeEngines();
  const recorder = recordConformance();
  const clock = createVirtualClock();
  const withHost = host ? { ...c, host } : c;
  const starting = createLocalNativeAdapter(fakes.engines).start({ context, config: withHost, credentials: {}, clock, signal, ...(punctuate ? { punctuate } : {}) }, recorder.events);
  return { ...fakes, ...recorder, starting, context, clock, host: withHost.host };
}

/** Starts a session with every seam ready to answer. */
async function open(c = config(), context = silent, host?: NativeHost, punctuate?: Punctuator) {
  const t = begin(c, context, host, undefined, punctuate);
  t.asr.ready();
  t.translation.ready();
  t.tts.ready();
  t.turns.ready();
  const session: AdapterSession = await t.starting;
  await settle();
  return { ...t, session };
}

const events = (log: ConformanceLog) => log.filter((e): e is AdapterEvent => e.kind !== 'marker');
const ofKind = <K extends AdapterEvent['kind']>(log: ConformanceLog, kind: K) =>
  events(log).filter((e) => e.kind === kind).map((e) => e.payload as Extract<AdapterEvent, { kind: K }>['payload']);
function segments(log: ConformanceLog, side: 'source' | 'translation') {
  const bySide = new Map<number, { origin?: string; text: string; closed: boolean }>();
  for (const e of events(log)) {
    if (e.kind === 'segmentOpened' && e.payload.side === side) bySide.set(e.payload.ref, { origin: e.payload.origin, text: '', closed: false });
    else if (e.kind === 'segmentText') { const s = bySide.get(e.payload.ref); if (s) s.text = e.payload.text; }
    else if (e.kind === 'segmentClosed') { const s = bySide.get(e.payload.ref); if (s) s.closed = true; }
  }
  return [...bySide.values()];
}
const conformant = (log: ConformanceLog, context: SessionContext) => expect(checkConformance(log, context)).toEqual([]);

describe('opening', () => {
  it("every seam is made on the request's clock (#578 ruling 23)", async () => {
    const t = await open(config({ tts: TTS }), speaking);
    expect(t.clocks).toEqual({ asr: t.clock, translation: t.clock, tts: t.clock });
    conformant(t.log, speaking);
  });

  it('the host it reports plans to is the one its config carries (#578 ruling 18)', async () => {
    const host = createFakeNativeHost();
    const t = await open(config({ host }));
    expect(host.plans.map((p) => p.stage)).toEqual(['asr', 'translation']);
    conformant(t.log, silent);
  });

  it("loads in the builder's order, ASR and translation first, then TTS, then the turn detector (#578 ruling 15)", async () => {
    const a = await open(config({ tts: TTS }), speaking);
    expect(a.calls).toEqual(['asr', 'translation', 'tts', 'turns']);
    const b = await open(config({ tts: TTS, asrFirst: false }), speaking);
    expect(b.calls).toEqual(['translation', 'asr', 'tts', 'turns']);
    expect(b.translation.inits[0]).toEqual({ sourceLang: 'ja', targetLang: 'en', modelId: 'mt-a', device: 'auto', variant: undefined, asrModel: 'asr-a', ttsModel: 'tts-a' });
    expect(a.turns.inits[0]).toEqual({ turns: 'auto', vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4 }, limit: { maxSpeechSeconds: 19 }, cutBack: true });
    conformant(a.log, speaking);
    conformant(b.log, speaking);
  });

  it('asr init asks for a clean transcript when the config does', async () => {
    const on = await open(config({ asr: { modelId: 'asr-a', device: 'auto', transcriptStyle: 'clean' } }));
    expect(on.asr.inits[0]).toMatchObject({ transcriptStyle: 'clean' });
    const off = await open(config());
    expect(off.asr.inits[0]).not.toHaveProperty('transcriptStyle');
  });

  it('asr init asks for partials when the config does', async () => {
    const on = await open(config({ asr: { modelId: 'asr-a', device: 'auto', partials: true } }));
    expect(on.asr.inits[0]).toMatchObject({ partials: true });
    const off = await open(config());
    expect(off.asr.inits[0]).not.toHaveProperty('partials');
  });

  it('asr init asks for no partials while the legacy sentence cutter is on, so such a session runs as before live text', async () => {
    const asr = { modelId: 'asr-a', device: 'auto' as const, partials: true as const };
    const cutting = await open(config({ asr, jobSentences: 1 }), silent, undefined, async () => null);
    expect(cutting.asr.inits[0]).not.toHaveProperty('partials');
    const live = await open(config({ asr }), silent, undefined, async () => null);
    expect(live.asr.inits[0]).toMatchObject({ partials: true });
  });

  it('an offline recognizer asks the turn detector to cut back; a streaming one does not', async () => {
    const offline = await open(config());
    expect(offline.turns.inits[0]).toMatchObject({ cutBack: true });
    const streaming = await open(config({ asr: { modelId: 'asr-a', device: 'auto', streaming: true } }));
    expect(streaming.turns.inits[0]).not.toHaveProperty('cutBack');
  });

  it("an end mark's back reaches the sidecar with it", async () => {
    const t = await open(config());
    t.turns.mark('start');
    t.turns.mark('end', 512);
    t.turns.mark('start');
    t.turns.mark('end');
    expect(t.asr.marks).toEqual(['start', 'end', 'start', 'end']);
    expect(t.asr.backs).toEqual([undefined, 512, undefined, undefined]);
  });

  it('says each model loaded, and hands each plan to the host (#578 ruling 14)', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    expect(ofKind(t.log, 'loading')).toEqual([
      { stage: 'asr', done: 1, total: 3 }, { stage: 'translation', done: 2, total: 3 }, { stage: 'tts', done: 3, total: 3 },
    ]);
    expect((t.host as ReturnType<typeof createFakeNativeHost>).plans.map((p) => [p.stage, p.plan.model, p.plan.device])).toEqual([
      ['asr', 'asr-a', 'cpu'], ['translation', 'mt-a', 'cpu'], ['tts', 'tts-a', 'cpu'],
    ]);
    const asrReady = (log: typeof t.log) => ofKind(log, 'frame').filter((f) => f.type === 'local.native.init.asr.ready').map((f) => f.payload);
    // A report without a warm-up says none.
    expect(asrReady(t.log)).toEqual([{ model: 'asr-a', device: 'cpu', backend: 'ct2', computeType: 'int8', loadTimeMs: 3 }]);
    conformant(t.log, speaking);
    // A GPU plan's warm-up is in the Logs line beside the load time.
    const w = begin();
    w.asr.ready({ loadTimeMs: 3, device: 'cuda', backend: 'native_asr', computeType: 'q8_0', warmupMs: 420 });
    w.translation.ready();
    w.turns.ready();
    await w.starting;
    expect(asrReady(w.log)).toEqual([{ model: 'asr-a', device: 'cuda', backend: 'native_asr', computeType: 'q8_0', loadTimeMs: 3, warmupMs: 420 }]);
  });

  it('an ASR load that fails rejects the start and ends every seam', async () => {
    const t = begin();
    t.asr.failInit('no such model');
    await expect(t.starting).rejects.toThrow('ASR engine init failed: no such model');
    expect([t.asr.disposes, t.translation.disposes, t.turns.disposes]).toEqual([1, 1, 1]);
    conformant(t.log, silent);
  });

  it('a cancelled start rejects at once and ends every seam', async () => {
    const ac = new AbortController();
    const t = begin(config(), silent, createFakeNativeHost(), ac.signal);
    ac.abort(new Error('cancelled'));
    await expect(t.starting).rejects.toThrow('cancelled');
    expect(t.asr.disposes).toBe(1);
    conformant(t.log, silent);
  });

  it('a turn detector that never loads fails the start after its timeout', async () => {
    const t = begin();
    t.asr.ready();
    t.translation.ready();
    await settle();
    t.clock.advance(VAD_INIT_TIMEOUT_MS);
    await expect(t.starting).rejects.toThrow('Turn detector init timeout');
    conformant(t.log, silent);
  });

  it('a turn detector that fails to load rejects the start and ends every seam', async () => {
    const t = begin();
    t.asr.ready();
    t.translation.ready();
    t.turns.failInit('model missing');
    await expect(t.starting).rejects.toThrow('model missing');
    expect([t.asr.disposes, t.translation.disposes, t.turns.disposes]).toEqual([1, 1, 1]);
    conformant(t.log, silent);
  });

  it('a turn detector that cannot even be created rejects the start before any other seam is made (nothing throws outside the promise)', async () => {
    const fakes = createFakeNativeEngines();
    const made: string[] = [];
    const engines: LocalNativeEngines = {
      asr: () => { made.push('asr'); return fakes.asr; },
      translation: () => { made.push('translation'); return fakes.translation; },
      tts: () => { made.push('tts'); return fakes.tts; },
      turns: () => { throw new Error('no worker'); },
    };
    const recorder = recordConformance();
    const starting = createLocalNativeAdapter(engines).start(
      { context: speaking, config: config({ tts: TTS }), credentials: {}, clock: createVirtualClock(), signal: new AbortController().signal },
      recorder.events,
    );
    await expect(starting).rejects.toThrow('no worker');
    expect(made).toEqual([]);
    conformant(recorder.log, speaking);
  });

  it('TTS that fails to load leaves the session without speech, and says so (#578 ruling 10)', async () => {
    const t = begin(config({ tts: TTS }), speaking);
    t.asr.ready();
    t.translation.ready();
    t.tts.failInit('out of memory');
    t.turns.ready();
    await t.starting;
    await settle();
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded' })]);
    conformant(t.log, speaking);
  });

  it('a clone-only model with no clip is not loaded, and says so', async () => {
    const t = await open(config({ tts: { ...TTS, capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking);
    expect(t.calls).not.toContain('tts');
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded' })]);
    conformant(t.log, speaking);
  });

  it("a voice the card refuses keeps tts_degraded and carries the engine's reason, without its prefix and status", async () => {
    const clips: NativeHost['voiceStore'] = () => ({ list: async () => [{ id: 3, name: 'clip 3' }], resolveApply: async () => ({ kind: 'clip', audio: new Float32Array([1]), sampleRate: 24000, transcript: 'こんにちは' }) });
    const reason = "zipvoice cannot read 'こ' (U+3053) in the reference clip's transcript: it reads Chinese characters and ASCII letters only";
    const t = begin(config({ tts: { ...TTS, voice: 'custom:3', capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking, createFakeNativeHost({ voiceStore: clips }));
    t.tts.refuseReference = new Error(`sk_tts_set_voice: ${reason} (status -1)`);
    t.asr.ready();
    t.translation.ready();
    t.tts.ready();
    t.turns.ready();
    await t.starting;
    await settle();
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded', params: { reason } })]);
    conformant(t.log, speaking);
  });

  it('a voice that fails for any other reason than a refusal keeps tts_degraded with no reason', async () => {
    const clips: NativeHost['voiceStore'] = () => ({ list: async () => [{ id: 3, name: 'clip 3' }], resolveApply: async () => ({ kind: 'clip', audio: new Float32Array([1]), sampleRate: 24000, transcript: 'hello' }) });
    const t = begin(config({ tts: { ...TTS, voice: 'custom:3', capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking, createFakeNativeHost({ voiceStore: clips }));
    t.tts.refuseReference = new Error('sk_tts_set_voice: model is unloaded (status -2)');
    t.asr.ready();
    t.translation.ready();
    t.tts.ready();
    t.turns.ready();
    await t.starting;
    await settle();
    const [notice] = ofKind(t.log, 'degraded');
    expect(notice).toEqual(expect.objectContaining({ code: 'tts_degraded' }));
    expect(notice).not.toHaveProperty('params');
  });

  it('a voice-clip lookup that throws leaves the session without speech, and the text goes on (#578 ruling 10)', async () => {
    const host = createFakeNativeHost({ voiceStore: () => { throw new Error('lookup broke'); } });
    const t = await open(config({ tts: { ...TTS, capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking, host);
    expect(t.tts.disposes).toBe(1);
    expect(t.calls).not.toContain('tts');
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded', message: expect.stringContaining('lookup broke') })]);
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'Hello.', closed: true }]);
    expect(t.tts.spoken).toEqual([]);
    conformant(t.log, speaking);
  });

  it('in Both, a participant leg on a clip-only model is text only and says participant_tts_needs_clip once, even with a stored clip', async () => {
    const clips: NativeHost['voiceStore'] = () => ({ list: async () => [{ id: 3, name: 'clip 3' }], resolveApply: async () => ({ kind: 'clip', audio: new Float32Array([1]), sampleRate: 24000, transcript: 'x' }) });
    const t = await open(config({ tts: { ...TTS, leg: 'participant', defaultVoice: true, voice: 'custom:3', capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking, createFakeNativeHost({ voiceStore: clips }));
    expect(t.tts.disposes).toBe(1);
    expect(t.calls).not.toContain('tts');
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'participant_tts_needs_clip', params: { target: 'en' } })]);
    conformant(t.log, speaking);
  });

  it('in Both, a participant leg speaks with the default voice, never the stored one', async () => {
    const host = createFakeNativeHost({ listVoices: async () => [{ name: 'Alice', language: 'en', curated: true, unstable: false, default: false }, { name: 'Bella', language: 'en', curated: true, unstable: false, default: true }] });
    const t = await open(config({ tts: { ...TTS, leg: 'participant', defaultVoice: true, voice: 'builtin:Alice' } }), speaking, host);
    expect(t.tts.voices).toEqual(['Bella']);
    conformant(t.log, speaking);
  });

  it('a participant leg running alone (Other) applies the stored built-in voice', async () => {
    const host = createFakeNativeHost({ listVoices: async () => [{ name: 'Alice', language: 'en', curated: true, unstable: false, default: false }, { name: 'Bella', language: 'en', curated: true, unstable: false, default: true }] });
    const t = await open(config({ tts: { ...TTS, leg: 'participant', voice: 'builtin:Alice' } }), speaking, host);
    expect(t.tts.inits[0]).toMatchObject({ leg: 'participant' });
    expect(t.tts.voices).toEqual(['Alice']);
    conformant(t.log, speaking);
  });

  it('a participant leg running alone (Other) on a clip-only model speaks with the stored clip', async () => {
    const clips: NativeHost['voiceStore'] = () => ({ list: async () => [{ id: 3, name: 'clip 3' }], resolveApply: async () => ({ kind: 'clip', audio: new Float32Array([1]), sampleRate: 24000, transcript: 'x' }) });
    const t = await open(config({ tts: { ...TTS, leg: 'participant', voice: 'custom:3', capability: { builtin: 'none', custom: 'clip', required: true } } }), speaking, createFakeNativeHost({ voiceStore: clips }));
    expect(t.calls).toContain('tts');
    expect(t.tts.inits[0]).toMatchObject({ leg: 'participant' });
    expect(t.tts.references).toEqual([{ sampleRate: 24000, transcript: 'x' }]);
    expect(ofKind(t.log, 'degraded')).toEqual([]);
    conformant(t.log, speaking);
  });

  it('a speaker leg still applies the stored voice', async () => {
    const host = createFakeNativeHost({ listVoices: async () => [{ name: 'Alice', language: 'en', curated: true, unstable: false, default: false }, { name: 'Bella', language: 'en', curated: true, unstable: false, default: true }] });
    const t = await open(config({ tts: { ...TTS, voice: 'builtin:Alice' } }), speaking, host);
    expect(t.tts.voices).toEqual(['Alice']);
  });

  it('a leg that speaks with no voice for its target says so once, naming the language (#619)', async () => {
    const t = await open(config({ ttsUnavailable: 'speaker_tts_missing' }), speaking);
    expect(t.calls).not.toContain('tts');
    expect(ofKind(t.log, 'degraded')).toEqual([{ code: 'speaker_tts_missing', message: 'Translation the other side hears is text only: no speech model speaks en.', params: { target: 'en' } }]);
    conformant(t.log, speaking);
    const quiet = await open(config({ ttsUnavailable: 'speaker_tts_missing' }), silent);
    expect(ofKind(quiet.log, 'degraded')).toEqual([]);
  });

  it('a transcription-only session says so once', async () => {
    const t = await open(config({ translation: null }));
    expect(t.calls).toEqual(['asr', 'turns']);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'translation_unavailable' })]);
    conformant(t.log, silent);
  });
});

describe('speech in, text out', () => {
  it('a partial opens the source segment, the final closes it, and the translation streams into its own (#578 ruling 8)', async () => {
    const t = await open();
    t.asr.partial('こんにち');
    t.asr.final('こんにちは');
    expect(t.translation.calls).toEqual([{ text: 'こんにちは', systemPrompt: 'Translate ja to en.', wrapTranscript: true }]);
    t.translation.stream('Hel');
    t.translation.stream('Hello');
    t.translation.answer('Hello.');
    await settle();
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'こんにちは', closed: true }]);
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'Hello.', closed: true }]);
    conformant(t.log, silent);
  });

  it("a translation's answer states all of it stable; a partial states none (#578 ruling 8)", async () => {
    const t = await open();
    t.asr.final('こんにちは');
    t.translation.stream('Hello.');
    t.translation.answer('Hello.');
    await settle();
    const translationRefs = new Set(ofKind(t.log, 'segmentOpened').filter((o) => o.side === 'translation').map((o) => o.ref));
    const texts = ofKind(t.log, 'segmentText').filter((e) => translationRefs.has(e.ref));
    expect(texts).toEqual([{ ref: expect.any(Number), text: 'Hello.' }, { ref: expect.any(Number), text: 'Hello.', stableLen: 6 }]);
    conformant(t.log, silent);
  });

  it('a failed translation closes what streamed and says translation_failed', async () => {
    const t = await open();
    t.asr.final('こんにちは');
    t.translation.stream('Hel');
    t.translation.reject('timed out');
    await settle();
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'Hel', closed: true }]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'translation_failed' })]);
    conformant(t.log, silent);
  });

  it('typed text: a source segment exactly as typed, and its job', async () => {
    const t = await open();
    t.mark('appendText', '  hi  ');
    t.session.appendText('  hi  ');
    expect(t.translation.calls[0].text).toBe('hi');
    t.translation.answer('やあ');
    await settle();
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '  hi  ', closed: true }]);
    conformant(t.log, silent);
  });

  it('an id-less ASR error drops the utterance and says transcription_failed', async () => {
    const t = await open();
    t.asr.partial('こん');
    t.asr.fail('feeder failed');
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'こん', closed: true }]);
    expect(t.translation.calls).toEqual([]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'transcription_failed' })]);
    conformant(t.log, silent);
  });

  it('the leg\'s audio goes to the turn detector alone, and what comes back goes to the sidecar in order, marks between the samples', async () => {
    const t = await open();
    const input = new Int16Array([1, 2]);
    t.session.appendAudio(input);
    // The detector takes a copy: the runner reuses its array.
    expect(t.turns.fed).toEqual([new Int16Array([1, 2])]);
    expect(t.asr.fed).toEqual([]);
    t.turns.audio(new Int16Array([1]));
    t.turns.mark('start');
    t.turns.audio(new Int16Array([2]));
    t.turns.mark('end');
    t.turns.mark('cancel');
    expect(t.asr.fed).toEqual([new Int16Array([1]), new Int16Array([2])]);
    expect(t.asr.marks).toEqual(['start', 'end', 'cancel']);
    expect(t.asr.order).toEqual(['audio', 'start', 'audio', 'end', 'cancel']);
    conformant(t.log, silent);
  });

  it('a start mark is a Logs line; audio and marks after stop reach nothing', async () => {
    const t = await open();
    t.turns.mark('start');
    expect(ofKind(t.log, 'frame').map((f) => f.type)).toContain('local.native.speech_start');
    void t.session.stop();
    t.turns.audio(new Int16Array([3]));
    t.turns.mark('end');
    expect(t.asr.fed).toEqual([]);
    expect(t.asr.marks).toEqual(['start']);
  });

  it('a manual turn: the key down begins a press, the release drains the detector and flushes the sidecar only on its answer; a failed flush is only a frame', async () => {
    const t = await open(config(), { ...silent, turns: 'manual' });
    t.asr.flushResult = Promise.reject(new Error('flush timed out'));
    t.session.beginTurn();
    t.session.endTurn();
    expect(t.turns.begins).toEqual([1]);
    expect(t.turns.drains).toEqual([1]);
    // No 700 ms silent tail, and no flush yet: the detector has not delivered the end of the press.
    expect(t.asr.fed).toEqual([]);
    expect(t.asr.flushes).toBe(0);
    t.turns.mark('end');
    t.turns.drained();
    await settle();
    expect(t.asr.flushes).toBe(1);
    expect(ofKind(t.log, 'frame').map((f) => f.type)).toContain('local.native.asr.flush.error');
    expect(ofKind(t.log, 'failed')).toEqual([]);
    conformant(t.log, silent);
  });

  it('a drained answer with no release owing it flushes nothing, and two releases are two flushes', async () => {
    const t = await open(config(), { ...silent, turns: 'manual' });
    t.turns.drained();
    expect(t.asr.flushes).toBe(0);
    t.session.beginTurn(); t.session.endTurn();
    t.session.beginTurn(); t.session.endTurn();
    expect(t.turns.drains).toEqual([1, 2]);
    t.turns.drained();
    t.turns.drained();
    t.turns.drained();
    expect(t.asr.flushes).toBe(2);
  });

  it('a Smart Turn connection that answers after the wait is released', async () => {
    const fakes = createFakeNativeEngines();
    const released: string[] = [];
    let answer: ((c: unknown) => void) | null = null;
    const engines: LocalNativeEngines = { ...fakes.engines, turn: () => new Promise((resolve) => { answer = resolve; }) as never };
    const smart = config({ vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, smartTurn: { checkAfter: 0.3, threshold: 0.5 } } });
    const clock = createVirtualClock();
    const starting = createLocalNativeAdapter(engines).start({ context: silent, config: smart, credentials: {}, clock, signal: new AbortController().signal }, recordConformance().events);
    fakes.asr.ready(); fakes.translation.ready();
    await settle();
    clock.advance(VAD_INIT_TIMEOUT_MS);
    await settle();
    fakes.turns.ready();
    await starting;
    expect(fakes.turns.inits[0].turnPort).toBeUndefined();
    answer!({ port: new MessageChannel().port1, release: () => { released.push('late'); } });
    await settle();
    expect(released).toEqual(['late']);
  });

  it('a release with no press begun flushes the sidecar at once, with no drain', async () => {
    const t = await open(config(), { ...silent, turns: 'manual' });
    t.session.endTurn();
    expect(t.turns.drains).toEqual([]);
    expect(t.asr.flushes).toBe(1);
  });

  it('a Smart Turn connection that never answers starts the leg on Normal after the detector\'s wait', async () => {
    const fakes = createFakeNativeEngines();
    const engines: LocalNativeEngines = { ...fakes.engines, turn: () => new Promise(() => {}) };
    const smart = config({ vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, smartTurn: { checkAfter: 0.3, threshold: 0.5 } } });
    const clock = createVirtualClock();
    const starting = createLocalNativeAdapter(engines).start({ context: silent, config: smart, credentials: {}, clock, signal: new AbortController().signal }, recordConformance().events);
    fakes.asr.ready(); fakes.translation.ready();
    await settle();
    clock.advance(VAD_INIT_TIMEOUT_MS);
    await settle();
    fakes.turns.ready();
    await starting;
    expect(fakes.turns.inits[0].turnPort).toBeUndefined();
  });

  it('a cancelled press is a cancel for the detector, which ends in a cancel mark; the sidecar is not flushed', async () => {
    const t = await open(config(), { ...silent, turns: 'manual' });
    t.session.beginTurn();
    t.session.cancelTurn();
    expect(t.turns.cancels).toEqual([1]);
    expect(t.asr.flushes).toBe(0);
    expect(t.turns.drains).toEqual([]);
  });

  it('Smart Turn: a port is opened for an automatic leg that asked for it, and released at stop; manual turns open none', async () => {
    const fakes = createFakeNativeEngines();
    const released: string[] = [];
    const port = new MessageChannel().port1;
    const engines: LocalNativeEngines = { ...fakes.engines, turn: async () => ({ port, release: () => { released.push('released'); } }) as never };
    const smart = config({ vad: { threshold: 0.3, minSilenceDuration: 1.4, minSpeechDuration: 0.4, smartTurn: { checkAfter: 0.3, threshold: 0.5 } } });
    const recorder = recordConformance();
    const clock = createVirtualClock();
    const starting = createLocalNativeAdapter(engines).start({ context: silent, config: smart, credentials: {}, clock, signal: new AbortController().signal }, recorder.events);
    fakes.asr.ready(); fakes.translation.ready();
    await settle();
    fakes.turns.ready();
    const session = await starting;
    expect(fakes.turns.inits[0].turnPort).toBe(port);
    void session.stop();
    expect(released).toEqual(['released']);
    port.close();

    const manual = createFakeNativeEngines();
    const open2 = createLocalNativeAdapter({ ...manual.engines, turn: async () => ({ port, release: () => {} }) as never }).start(
      { context: { ...silent, turns: 'manual' }, config: smart, credentials: {}, clock: createVirtualClock(), signal: new AbortController().signal }, recordConformance().events);
    manual.asr.ready(); manual.translation.ready(); manual.turns.ready();
    await open2;
    expect(manual.turns.inits[0].turnPort).toBeUndefined();
  });
});

describe('speech out', () => {
  it('a one-shot sentence is one ranged clip', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    t.tts.say();
    await settle();
    expect(ofKind(t.log, 'audio').map((a) => a.range)).toEqual([[0, 6]]);
    conformant(t.log, speaking);
  });

  it.each([['qwen3_tts', 1], ['supertonic', 1.5]])('its audio states the speed the engine spoke at: %s at a requested 1.5 is %s', async (family, stated) => {
    const t = begin(config({ tts: { ...TTS, speed: 1.5 } }), speaking);
    t.asr.ready(); t.translation.ready(); t.tts.ready({ family }); t.turns.ready();
    await t.starting;
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    t.tts.say();
    await settle();
    expect(ofKind(t.log, 'audio').map((a) => a.speed)).toEqual([stated]);
  });

  it('a streaming sentence arrives chunk by chunk, and its range is filled in afterwards (#578 ruling 9)', async () => {
    const t = begin(config({ tts: TTS }), speaking);
    t.asr.ready(); t.translation.ready(); t.tts.ready({ streaming: true }); t.turns.ready();
    await t.starting;
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    t.tts.chunk();
    t.tts.chunk();
    t.tts.finish();
    await settle();
    expect(ofKind(t.log, 'audio').map((a) => a.range)).toEqual([undefined, undefined]);
    expect(ofKind(t.log, 'speechRanges')).toEqual([{ ref: expect.any(Number), ranges: [{ index: 0, range: [0, 3] }, { index: 1, range: [3, 6] }] }]);
    conformant(t.log, speaking);
  });

  it('applies the stored built-in voice before the first sentence', async () => {
    const host = createFakeNativeHost({ listVoices: async () => [{ name: 'Bella', language: 'en', curated: true, unstable: false, default: true }] });
    const t = await open(config({ tts: { ...TTS, voice: 'builtin:Bella' } }), speaking, host);
    expect(t.tts.voices).toEqual(['Bella']);
    conformant(t.log, speaking);
  });

  it('no audio when the leg does not speak', async () => {
    const t = await open(config({ tts: TTS }), silent);
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    expect(t.tts.spoken).toEqual([]);
    conformant(t.log, silent);
  });
});

describe('failing and ending', () => {
  it('a closed ASR socket fails the session', async () => {
    const t = await open();
    t.asr.close();
    expect(ofKind(t.log, 'failed')).toEqual([{ message: 'The local engine stopped: native host disconnected' }]);
    t.asr.final('late');
    expect(ofKind(t.log, 'segmentOpened')).toEqual([]);
    conformant(t.log, silent);
  });

  it('a closed TTS socket stops speech only', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    t.tts.close();
    expect(ofKind(t.log, 'failed')).toEqual([]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded' })]);
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    expect(t.tts.spoken).toEqual([]);
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'Hello.', closed: true }]);
    conformant(t.log, speaking);
  });

  it('a TTS socket that closes while the voice is applied stops speech only, said once', async () => {
    let listed: (v: never[]) => void = () => {};
    const host = createFakeNativeHost({ listVoices: () => new Promise<never[]>((resolve) => { listed = resolve; }) });
    const t = begin(config({ tts: { ...TTS, voice: 'builtin:Bella' } }), speaking, host);
    t.asr.ready();
    t.translation.ready();
    t.tts.ready();
    t.turns.ready();
    await settle();
    t.tts.close('native host disconnected');
    listed([]);
    await t.starting;
    await settle();
    expect(ofKind(t.log, 'failed')).toEqual([]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded', message: 'Speech synthesis stopped: native host disconnected' })]);
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    expect(t.tts.spoken).toEqual([]);
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'Hello.', closed: true }]);
    conformant(t.log, speaking);
  });

  it('a TTS that dies while a sentence is speaking ends that speech at once, and the next job still runs (#578 ruling 10)', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    // The synthesis stays pending on close: only the session's own race can end the job.
    t.tts.rejectsOnDispose = false;
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    expect(t.tts.spoken).toEqual(['Hello.']);
    t.asr.final('さようなら');
    t.tts.close();
    await settle();
    expect(t.translation.calls.map((c) => c.text)).toEqual(['こんにちは', 'さようなら']);
    t.translation.answer('Goodbye.');
    await settle();
    expect(segments(t.log, 'translation')).toEqual([
      { origin: 'u1', text: 'Hello.', closed: true },
      { origin: 'u2', text: 'Goodbye.', closed: true },
    ]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'tts_degraded' })]);
    expect(ofKind(t.log, 'audio')).toEqual([]);
    expect(t.tts.spoken).toEqual(['Hello.']);
    conformant(t.log, speaking);
  });

  it('a turn detector that fails after it is ready fails the session', async () => {
    const t = await open();
    t.turns.fail('segmenter died');
    expect(ofKind(t.log, 'failed')).toEqual([{ message: 'Turn detection stopped: segmenter died' }]);
    conformant(t.log, silent);
  });

  it('a turn detector that fails again after the session failed says nothing more', async () => {
    const t = await open();
    t.turns.fail('segmenter died');
    t.turns.fail('segmenter died again');
    t.asr.close();
    expect(ofKind(t.log, 'failed')).toEqual([{ message: 'Turn detection stopped: segmenter died' }]);
    conformant(t.log, silent);
  });

  it('stop ends every seam before its first await', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    t.mark('stop');
    void t.session.stop();
    expect([t.asr.disposes, t.translation.disposes, t.tts.disposes, t.turns.disposes]).toEqual([1, 1, 1, 1]);
    conformant(t.log, speaking);
  });

  it('stop during a streaming sentence emits nothing after', async () => {
    const t = begin(config({ tts: TTS }), speaking);
    t.asr.ready(); t.translation.ready(); t.tts.ready({ streaming: true }); t.turns.ready();
    const session = await t.starting;
    t.asr.final('こんにちは');
    t.translation.answer('Hello.');
    await settle();
    t.tts.chunk();
    t.mark('stop');
    await session.stop();
    const before = t.log.length;
    t.asr.final('late');
    await settle();
    expect(t.log.length).toBe(before);
    conformant(t.log, speaking);
  });
});

describe('when an utterance was heard (design §6.4)', () => {
  const enSilent: SessionContext = { ...silent, direction: { source: 'en', target: 'ja' } };
  /** The source segments' texts, in order. */
  const sourceTexts = (log: ConformanceLog) => {
    const refs = new Set(ofKind(log, 'segmentOpened').filter((o) => o.side === 'source').map((o) => o.ref));
    return ofKind(log, 'segmentText').filter((e) => refs.has(e.ref));
  };
  const lastOf = <T>(list: readonly T[]): T | undefined => list[list.length - 1];
  /** Each heard text's first start and last end, rounded. */
  const spansOf = (texts: ReturnType<typeof sourceTexts>) => texts.map((e) => {
    const pieces = e.heard!.pieces;
    return [Math.round(pieces[0].startAt), Math.round(pieces[pieces.length - 1].endAt)];
  });

  it('a final states when it was heard, shared out by its characters: it ended when recognition began, and began its length before', async () => {
    const t = await open();
    t.clock.advance(5000);
    t.asr.partial('こんにちは');
    // The final repeats the last partial: it is sent again, for when it was heard.
    t.asr.onResult?.({ text: 'こんにちは', durationMs: 1000, recognitionTimeMs: 300 });
    expect(sourceTexts(t.log).map((e) => e.heard)).toEqual([
      undefined,
      {
        pieces: [
          { at: 0, len: 1, startAt: 3700, endAt: 3900 },
          { at: 1, len: 1, startAt: 3900, endAt: 4100 },
          { at: 2, len: 1, startAt: 4100, endAt: 4300 },
          { at: 3, len: 1, startAt: 4300, endAt: 4500 },
          { at: 4, len: 1, startAt: 4500, endAt: 4700 },
        ],
        stableLen: 5,
      },
    ]);
    conformant(t.log, silent);
  });

  it('a final that waited for the model behind the other side ended that much earlier too', async () => {
    const t = await open();
    t.clock.advance(5000);
    t.asr.onResult?.({ text: 'こんにちは', durationMs: 1000, recognitionTimeMs: 300, queuedMs: 400 });
    const pieces = lastOf(sourceTexts(t.log))!.heard!.pieces;
    expect([pieces[0].startAt, pieces[pieces.length - 1].endAt]).toEqual([3300, 4300]);
  });

  it('the source auto speed reads is as long as before: from the first piece’s start to the last one’s end', async () => {
    const t = await open();
    t.clock.advance(5000);
    t.asr.onResult?.({ text: '今日は。晴れ。', durationMs: 1000, recognitionTimeMs: 300 });
    const pieces = lastOf(sourceTexts(t.log))!.heard!.pieces;
    expect([pieces[0].startAt, pieces[pieces.length - 1].endAt]).toEqual([3700, 4700]);
  });

  it('so History gives each sentence of a final its own part of the time it was heard, not the time the text arrived', async () => {
    const t = await open();
    t.clock.advance(5000);
    const text = '今日は。晴れ。';
    t.asr.onResult?.({ text, durationMs: 1000, recognitionTimeMs: 300 });
    const heard = lastOf(sourceTexts(t.log))!.heard;
    // The text arrived at once, at 5000: without the heard pieces both sentences would be estimated there.
    const { added } = createSegmentCut().update({ text, final: true, openedAt: 5000, marks: [{ len: text.length, at: 5000 }], heard, now: 5000 });
    expect(added.map((s) => s.timeKind)).toEqual(['given', 'given']);
    const [first, second] = added;
    // In order, not overlapping, together the final's span: 今日は takes three of its five characters' time.
    expect(first.startAt).toBe(3700);
    expect(first.endAt).toBe(second.startAt);
    expect(second.endAt).toBe(4700);
    expect(first.endAt).toBe(4300);
  });

  it('a streaming recognizer’s final states no heard span: its duration counts from the stream’s start, not from the utterance', async () => {
    const t = await open(config({ asr: { modelId: 'asr-a', device: 'auto', streaming: true } }));
    t.clock.advance(65_000);
    // The engine reports the cumulative audio fed to the stream: 60 s of it, for a short final.
    t.asr.onResult?.({ text: 'こんにちは', durationMs: 60_000, recognitionTimeMs: 0 });
    expect(sourceTexts(t.log).map((e) => e.heard)).toEqual([undefined]);
    conformant(t.log, silent);
  });

  it('a final without a length states none, as before', async () => {
    const t = await open();
    t.asr.onResult?.({ text: 'こんにちは', durationMs: 0, recognitionTimeMs: 100 });
    expect(sourceTexts(t.log).map((e) => e.heard)).toEqual([undefined]);
    conformant(t.log, silent);
  });

  it('in the stream shape, each chunk the final seals states its part of the final’s span, in order; a pending tail states none', async () => {
    const t = await open(config({ jobSentences: 2 }), enSilent, undefined, async () => null);
    t.clock.advance(10_000);
    // 39 letters over 3.9 s: 100 ms a letter, the first chunk's 18 from 6100.
    t.asr.onResult?.({ text: 'One is done. Two is done. Three is here. Four is over.', durationMs: 3900, recognitionTimeMs: 0 });
    const texts = sourceTexts(t.log);
    const heard = texts.filter((e) => e.heard);
    expect(heard.map((e) => e.text)).toEqual(['One is done. Two is done.', 'Three is here. Four is over.']);
    expect(spansOf(heard)).toEqual([[6100, 7900], [7900, 10000]]);
    const pieces = heard.flatMap((e) => e.heard!.pieces);
    pieces.forEach((p, i) => {
      expect(p.startAt).toBeGreaterThanOrEqual(6100 - 1e-6);
      expect(p.endAt).toBeLessThanOrEqual(10000 + 1e-6);
      if (i > 0) expect(p.startAt).toBeCloseTo(pieces[i - 1].endAt, 6);
    });
    expect(texts.filter((e) => !e.heard).map((e) => e.text)).toEqual(['One is done. Two is done. Three is here. Four is over.', 'Three is here. Four is over.']);
    conformant(t.log, enSilent);
  });

  it('in the stream shape, a chunk a partial sealed keeps the times its text arrived at; the final gives the rest after it', async () => {
    const t = await open(config({ jobSentences: 2 }), enSilent, undefined, async () => null);
    t.clock.advance(10_000);
    t.asr.partial('One is done. Two is done. Three is here');
    expect(sourceTexts(t.log).filter((e) => e.text === 'One is done. Two is done.').every((e) => !e.heard)).toBe(true);
    t.asr.onResult?.({ text: 'One is done. Two is done. Three is here. Four is over.', durationMs: 3900, recognitionTimeMs: 0 });
    const heard = sourceTexts(t.log).filter((e) => e.heard);
    expect(heard.map((e) => e.text)).toEqual(['Three is here. Four is over.']);
    // What the partial sealed took its 18 letters' share: the rest starts after it.
    expect(spansOf(heard)).toEqual([[7900, 10000]]);
    conformant(t.log, enSilent);
  });

  it('in the stream shape, a final without a length states none', async () => {
    const t = await open(config({ jobSentences: 2 }), enSilent, undefined, async () => null);
    t.asr.onResult?.({ text: 'One is done. Two is done. Three is here. Four is over.', durationMs: 0, recognitionTimeMs: 0 });
    expect(sourceTexts(t.log).length).toBeGreaterThan(0);
    expect(sourceTexts(t.log).every((e) => !e.heard)).toBe(true);
  });
});

describe('live text from an offline recognizer (pseudo-streaming)', () => {
  const en: SessionContext = { ...silent, direction: { source: 'en', target: 'ja' } };
  const liveConfig = (over: Partial<LocalNativeConfig> = {}) => config({ asr: { modelId: 'asr-a', device: 'auto', partials: true }, ...over });
  /** A re-run's partial: its first `stableLen` characters settled, 1 s of audio recognised in 100 ms, of segment `seg`. */
  const live = (stableLen: number, seg = 1) => ({ stableLen, durationMs: 1000, recognitionTimeMs: 100, seg });
  /** The source segments' texts, in order. */
  const sourceTexts = (log: ConformanceLog) => {
    const refs = new Set(ofKind(log, 'segmentOpened').filter((o) => o.side === 'source').map((o) => o.ref));
    return ofKind(log, 'segmentText').filter((e) => refs.has(e.ref));
  };
  const jobs = (t: { translation: { calls: Array<{ text: string }> } }) => t.translation.calls.map((c) => c.text);
  const framesOf = (log: ConformanceLog, type: string) => ofKind(log, 'frame').filter((f) => f.type === type).map((f) => f.payload);
  /** Answers each job as the translator is sent it, until none waits. */
  async function translateAll(t: { translation: { calls: unknown[]; answer(text: string): void } }, answered: number): Promise<void> {
    while (t.translation.calls.length > answered) {
      t.translation.answer(`T${answered++}`);
      await settle();
    }
  }

  it('a live partial states its stable length and pieces', async () => {
    const t = await open(liveConfig());
    t.clock.advance(5000);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('こんにちは', { stableLen: 3, durationMs: 1000, recognitionTimeMs: 300, seg: 1 });
    // The run's window ended when its recognition began, and began its length before: 3700 to 4700, 200 ms a character.
    expect(sourceTexts(t.log)).toEqual([{
      ref: expect.any(Number),
      text: 'こんにちは',
      heard: {
        pieces: [
          { at: 0, len: 1, startAt: 3700, endAt: 3900 },
          { at: 1, len: 1, startAt: 3900, endAt: 4100 },
          { at: 2, len: 1, startAt: 4100, endAt: 4300 },
          { at: 3, len: 1, startAt: 4300, endAt: 4500 },
          { at: 4, len: 1, startAt: 4500, endAt: 4700 },
        ],
        stableLen: 3,
      },
    }]);
    expect(framesOf(t.log, 'local.native.asr.partial')).toEqual([{ text: 'こんにちは', stableLen: 3 }]);
    conformant(t.log, silent);
  });

  it('clamps a stable length past the text', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.asr.partial(' One. Two ', live(50));
    expect(sourceTexts(t.log).map((e) => [e.text, e.heard?.stableLen])).toEqual([['One. Two', 8]]);
    // Leading spaces are not in the shown text: a stable length inside them is none.
    const u = await open(liveConfig(), en);
    u.turns.mark('start');
    u.asr.partial('  One two', live(1));
    expect(sourceTexts(u.log).map((e) => [e.text, e.heard?.stableLen])).toEqual([['One two', 0]]);
    conformant(t.log, en);
    conformant(u.log, en);
  });

  it('tentative words never reach a job', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    // "One." is settled, but no settled letter follows it yet: it may still be a pause, not an end.
    t.asr.partial('One. Two', live(4));
    t.asr.partial('One. Two. Three', live(4));
    expect(jobs(t)).toEqual([]);
    t.asr.partial('One. Two. Three', live(6));
    expect(jobs(t)).toEqual(['One.']);
    // The tentative tail is rewritten: still only what was settled.
    t.asr.partial('One. Too. Tree', live(6));
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One.']);
    conformant(t.log, en);
  });

  it("a finished settled sentence becomes a job with the utterance's origin", async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6));
    expect(t.translation.calls).toEqual([{ text: 'One.', systemPrompt: 'Translate ja to en.', wrapTranscript: true }]);
    t.translation.answer('イチ。');
    await settle();
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'One. Two', closed: false }]);
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'イチ。', closed: true }]);
    conformant(t.log, en);
  });

  it('the final enqueues only the rest', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6));
    t.turns.mark('end');
    t.asr.final('One. Two.');
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One.', 'Two.']);
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'One. Two.', closed: true }]);
    // Both stack in the utterance's bubble, in order.
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'T0', closed: true }, { origin: 'u1', text: 'T1', closed: true }]);
    conformant(t.log, en);
  });

  it('nothing is translated twice', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6));
    t.asr.partial('One. Two', live(6));
    // Two sentences become ready together: one job.
    t.asr.partial('One. Two. Three. Four', live(18));
    t.asr.partial('One. Two. Three. Four', live(18));
    t.turns.mark('end');
    t.asr.final('One. Two. Three. Four.');
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One.', 'Two. Three.', 'Four.']);
    expect(jobs(t).join(' ')).toBe('One. Two. Three. Four.');
    conformant(t.log, en);
  });

  it('without live partials the final is one job as today', async () => {
    const t = await open(config(), en);
    t.turns.mark('start');
    t.asr.partial('One. Two');
    t.turns.mark('end');
    t.asr.final('One. Two. Three.');
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One. Two. Three.']);
    expect(sourceTexts(t.log)[0].heard).toBeUndefined();
    expect(framesOf(t.log, 'local.native.asr.partial')).toEqual([{ text: 'One. Two' }]);
    conformant(t.log, en);
  });

  it('with the legacy SentenceCut on, live text is not asked for and the final is cut by sentences as before', async () => {
    const t = await open(liveConfig({ jobSentences: 2 }), en, undefined, async () => null);
    expect(t.asr.inits[0]).not.toHaveProperty('partials');
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.turns.mark('end');
    t.asr.final('One is done. Two is done. Three is here.');
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One is done. Two is done.', 'Three is here.']);
    conformant(t.log, en);
  });

  it('without translation a live partial makes no job, and transcribing alone states stable lengths', async () => {
    const t = await open(liveConfig({ translation: null, transcribesAlone: true }), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6));
    t.asr.partial('One. Two. Three', live(11));
    t.turns.mark('end');
    t.asr.final('One. Two. Three.');
    await settle();
    expect(sourceTexts(t.log).map((e) => e.heard?.stableLen)).toEqual([6, 11, 16]);
    expect(t.translation.calls).toEqual([]);
    expect(t.calls).toEqual(['asr', 'turns']);
    conformant(t.log, en);
  });

  it('a cancelled press empties its segment and drops its waiting jobs; a running job finishes', async () => {
    const manual: SessionContext = { ...en, turns: 'manual' };
    const t = await open(liveConfig(), manual);
    t.session.beginTurn();
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6));
    t.asr.partial('One. Two. Three', live(11));
    // "One." is translating; "Two." waits behind it.
    expect(jobs(t)).toEqual(['One.']);
    t.session.cancelTurn();
    t.turns.mark('cancel');
    expect(t.asr.marks).toEqual(['start', 'confirm', 'cancel']);
    const [source] = ofKind(t.log, 'segmentOpened').filter((o) => o.side === 'source');
    expect(events(t.log).slice(-3).filter((e) => e.kind !== 'frame')).toEqual([
      { kind: 'segmentText', payload: { ref: source.ref, text: '', heard: { pieces: [], stableLen: 0 } } },
      { kind: 'segmentClosed', payload: { ref: source.ref, origin: 'u1' } },
    ]);
    expect(framesOf(t.log, 'local.native.asr.retract')).toHaveLength(1);
    t.translation.answer('イチ。');
    await settle();
    expect(jobs(t)).toEqual(['One.']);
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }]);
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'イチ。', closed: true }]);
    // The next press is shown and translated as usual.
    t.session.beginTurn();
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Hello. World', live(8, 2));
    expect(jobs(t)).toEqual(['One.', 'Hello.']);
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: 'Hello. World', closed: false }]);
    conformant(t.log, manual);
  });

  it('a cancel of an unshown segment leaves the waiting utterance alone', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(6, 1));
    t.turns.mark('end');
    // Segment 2 opens and is dropped before it counted (a misfire) while segment 1 awaits its final.
    t.turns.mark('start');
    t.turns.mark('cancel');
    expect(sourceTexts(t.log).map((e) => e.text)).toEqual(['One. Two']);
    expect(framesOf(t.log, 'local.native.asr.retract')).toEqual([]);
    t.asr.final('One. Two.');
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One.', 'Two.']);
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'One. Two.', closed: true }]);
    conformant(t.log, en);
  });

  it('a late partial of a cancelled segment is dropped', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One', live(0, 1));
    t.turns.mark('cancel');
    t.asr.partial('One two', live(3, 1));
    // A segment cancelled before anything of it was shown.
    t.turns.mark('start');
    t.turns.mark('cancel');
    t.asr.partial('Noise', live(0, 2));
    // Segment 3 is live: a late partial of segment 1 still goes nowhere, its own shows.
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One two three', live(3, 1));
    t.asr.partial('Hello', live(0, 3));
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: 'Hello', closed: false }]);
    expect(jobs(t)).toEqual([]);
    conformant(t.log, en);
  });

  it('a failed final keeps only the settled text, and its last settled sentence is translated', async () => {
    const t = await open(liveConfig(), en);
    t.clock.advance(5000);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two', live(4));
    // "One. Two." is settled, " Three" is not; "One." is followed by a settled letter, so it is sent.
    t.asr.partial('One. Two. Three', live(9));
    expect(jobs(t)).toEqual(['One.']);
    t.turns.mark('end');
    t.asr.fail('decode failed');
    const [source] = ofKind(t.log, 'segmentOpened').filter((o) => o.side === 'source');
    // Closed with the settled prefix only, stated all stable, with the times its letters were heard.
    const texts = sourceTexts(t.log);
    const last = texts[texts.length - 1];
    expect(last).toMatchObject({ ref: source.ref, text: 'One. Two.', heard: { stableLen: 9 } });
    expect(last.heard!.pieces.map((p) => p.at)).toEqual([0, 1, 2, 5, 6, 7]);
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: 'One. Two.', closed: true }]);
    expect(framesOf(t.log, 'local.native.asr.retract')).toEqual([]);
    // History stores only the settled sentences, with their given times.
    const { added } = createSegmentCut().update({ text: last.text, final: true, openedAt: 0, marks: [], heard: last.heard, now: 5000 });
    expect(added.map((s) => [s.text, s.timeKind])).toEqual([['One.', 'given'], ['Two.', 'given']]);
    // The last settled sentence, held for a following letter, is translated too; the tentative word never is.
    await translateAll(t, 0);
    expect(jobs(t)).toEqual(['One.', 'Two.']);
    expect(segments(t.log, 'translation').map((s) => s.origin)).toEqual(['u1', 'u1']);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'transcription_failed' })]);
    // The next utterance has its own cutter: all of it is translated, from its start.
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One. Two. Three', live(6, 2));
    t.turns.mark('end');
    t.asr.final('One. Two. Three.');
    await translateAll(t, 2);
    expect(jobs(t)).toEqual(['One.', 'Two.', 'One.', 'Two. Three.']);
    conformant(t.log, en);
  });

  it('a failed final with nothing settled takes its segment back', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Uh huh', live(0));
    t.turns.mark('end');
    t.asr.fail('decode failed');
    const [source] = ofKind(t.log, 'segmentOpened').filter((o) => o.side === 'source');
    // Never closed as shown: its tentative words would be stored as final text. Taken back as a cancel takes it back.
    expect(events(t.log).filter((e) => e.kind === 'segmentText' || e.kind === 'segmentClosed').slice(-2)).toEqual([
      { kind: 'segmentText', payload: { ref: source.ref, text: '', heard: { pieces: [], stableLen: 0 } } },
      { kind: 'segmentClosed', payload: { ref: source.ref, origin: 'u1' } },
    ]);
    expect(framesOf(t.log, 'local.native.asr.retract')).toEqual([expect.objectContaining({ reason: 'error', text: 'Uh huh' })]);
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'transcription_failed' })]);
    // The next utterance opens its own segment.
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Hello', live(0, 2));
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: 'Hello', closed: false }]);
    expect(jobs(t)).toEqual([]);
    conformant(t.log, en);
  });

  it('an empty final takes back a segment that showed only tentative text', async () => {
    const t = await open(liveConfig(), en);
    const rerun = { runs: 1, aborted: 0, failed: 0, p50Ms: 100, maxMs: 100, intervalMs: [500, 500] as [number, number], stopped: false, off: false };
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Uh', live(0));
    t.turns.mark('end');
    t.asr.final('', { rerun });
    const [source] = ofKind(t.log, 'segmentOpened').filter((o) => o.side === 'source');
    // Never closed as shown: its tentative word would be stored as final text.
    expect(events(t.log).filter((e) => e.kind !== 'frame').slice(-2)).toEqual([
      { kind: 'segmentText', payload: { ref: source.ref, text: '', heard: { pieces: [], stableLen: 0 } } },
      { kind: 'segmentClosed', payload: { ref: source.ref, origin: 'u1' } },
    ]);
    expect(framesOf(t.log, 'local.native.asr.retract')).toEqual([expect.objectContaining({ reason: 'empty', rerun })]);
    // The next utterance opens its own segment.
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Hello', live(0, 2));
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: 'Hello', closed: false }]);
    expect(jobs(t)).toEqual([]);
    conformant(t.log, en);
    // A streaming model's empty final keeps today's path: the segment closes as shown.
    const s = await open(config({ asr: { modelId: 'asr-a', device: 'auto', streaming: true } }), en);
    s.turns.mark('start');
    s.asr.partial('Uh');
    s.turns.mark('end');
    s.asr.final('');
    expect(segments(s.log, 'source')).toEqual([{ origin: 'u1', text: 'Uh', closed: true }]);
    expect(framesOf(s.log, 'local.native.asr.retract')).toEqual([]);
    conformant(s.log, en);
  });

  it('a live partial of a newer segment never joins a stale one', async () => {
    const t = await open(liveConfig(), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Uh', live(0, 1));
    t.turns.mark('end');
    // Segment 1's final never comes (an empty one from an older engine sends nothing): segment 2 must not write into it.
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('Hello. World', live(8, 2));
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: 'Hello. World', closed: false }]);
    expect(jobs(t)).toEqual(['Hello.']);
    expect(segments(t.log, 'translation')).toEqual([]);
    t.translation.answer('こんにちは。');
    await settle();
    expect(segments(t.log, 'translation')).toEqual([{ origin: 'u2', text: 'こんにちは。', closed: true }]);
    // A cancel of that newer press takes it back.
    t.turns.mark('cancel');
    expect(segments(t.log, 'source')).toEqual([{ origin: 'u1', text: '', closed: true }, { origin: 'u2', text: '', closed: true }]);
    expect(framesOf(t.log, 'local.native.asr.retract').map((f) => (f as { reason: string }).reason)).toEqual(['stale', 'cancel']);
    conformant(t.log, en);
  });

  it('the end frame carries rerun stats', async () => {
    const t = await open(liveConfig(), en);
    const rerun = { runs: 4, aborted: 1, failed: 0, p50Ms: 120, maxMs: 210, intervalMs: [500, 840] as [number, number], stopped: false, off: false };
    t.turns.mark('start');
    t.asr.final('One.', { rerun });
    t.turns.mark('start');
    t.asr.final('Two.');
    const [withStats, without] = framesOf(t.log, 'local.native.asr.end') as Array<Record<string, unknown>>;
    expect(withStats).toMatchObject({ text: 'One.', rerun });
    expect(without).not.toHaveProperty('rerun');
  });
});

describe('speaker labels', () => {
  const en: SessionContext = { ...silent, direction: { source: 'en', target: 'ja' } };
  const labelled = (over: Partial<LocalNativeConfig> = {}) => config({ asr: { modelId: 'asr-a', device: 'auto', partials: true, speakers: true }, ...over });
  const live = (stableLen: number, seg: number, piece: number) => ({ stableLen, durationMs: 1000, recognitionTimeMs: 100, seg, piece });
  /** Each row as it last read, with who the log says spoke it. */
  function rowsOf(log: ConformanceLog, side: 'source' | 'translation') {
    const rows = new Map<number, { origin?: string; text: string; person?: string }>();
    for (const e of events(log)) {
      if (e.kind === 'segmentOpened' && e.payload.side === side) rows.set(e.payload.ref, { origin: e.payload.origin, text: '', person: e.payload.person });
      const row = e.kind === 'segmentText' ? rows.get(e.payload.ref) : undefined;
      if (row && e.kind === 'segmentText') { row.text = e.payload.text; row.person = e.payload.person ?? row.person; }
    }
    return [...rows.values()];
  }
  function say(t: Awaited<ReturnType<typeof open>>, text: string, seg: number, piece = 0) {
    if (piece === 0) { t.turns.mark('start'); t.turns.mark('confirm'); t.turns.mark('end'); }
    t.asr.final(text, { seg, piece });
  }

  it('asks the recognizer for them only when the config does', async () => {
    expect((await open(labelled())).asr.inits[0]).toMatchObject({ speakers: true });
    expect((await open(config())).asr.inits[0]).not.toHaveProperty('speakers');
    expect((await open(labelled())).asr.inits[0]).not.toHaveProperty('textOnly');
    expect((await open(labelled({ translation: null }))).asr.inits[0]).toMatchObject({ speakers: true, textOnly: true });
    expect((await open(labelled({ translation: null, transcribesAlone: true }))).asr.inits[0]).not.toHaveProperty('textOnly');
  });

  it('a speaker known after the row closed and its translation went out reaches both', async () => {
    const t = await open(labelled(), en);
    say(t, 'Hello there.', 1);
    t.translation.answer('T');
    await settle();
    expect(rowsOf(t.log, 'source')).toEqual([{ origin: 'u1', text: 'Hello there.', person: undefined }]);
    t.asr.speaker(1, 0, 2);
    expect(rowsOf(t.log, 'source')).toEqual([{ origin: 'u1', text: 'Hello there.', person: '2' }]);
    expect(rowsOf(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'T', person: '2' }]);
    // The same again says nothing; another corrects it.
    const said = ofKind(t.log, 'segmentText').length;
    t.asr.speaker(1, 0, 2);
    expect(ofKind(t.log, 'segmentText')).toHaveLength(said);
    t.asr.speaker(1, 0, 1);
    expect(rowsOf(t.log, 'translation')[0].person).toBe('1');
    conformant(t.log, en);
  });

  it('a speaker known first is on the rows as they open', async () => {
    const t = await open(labelled(), en);
    say(t, 'Hello there.', 1);
    t.asr.speaker(1, 0, 1);
    t.translation.answer('T');
    await settle();
    expect(ofKind(t.log, 'segmentOpened').find((o) => o.side === 'translation')).toMatchObject({ person: '1' });
    conformant(t.log, en);
  });

  it("a change of speaker makes another utterance, with its own row, translation and speaker", async () => {
    const t = await open(labelled(), en);
    say(t, 'Is it ready?', 1);
    say(t, 'Yes, it is.', 1, 1);
    t.asr.speaker(1, 1, 2);
    t.asr.speaker(1, 0, 1);
    t.translation.answer('T0');
    await settle();
    t.translation.answer('T1');
    await settle();
    expect(rowsOf(t.log, 'source')).toEqual([{ origin: 'u1', text: 'Is it ready?', person: '1' }, { origin: 'u2', text: 'Yes, it is.', person: '2' }]);
    expect(rowsOf(t.log, 'translation')).toEqual([{ origin: 'u1', text: 'T0', person: '1' }, { origin: 'u2', text: 'T1', person: '2' }]);
    conformant(t.log, en);
  });

  it("a later piece's live text never joins an earlier piece's open row", async () => {
    const t = await open(labelled({ translation: null }), en);
    t.turns.mark('start');
    t.turns.mark('confirm');
    t.asr.partial('One', live(3, 1, 0));
    t.asr.partial('Two', live(3, 1, 1));
    t.asr.speaker(1, 1, 2);
    const rows = rowsOf(t.log, 'source');
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({ text: 'Two', person: '2' });
    expect(rows[0].person).toBeUndefined();
    conformant(t.log, en);
  });

  it('labels that cannot start are said once, and the session goes on', async () => {
    const t = begin(labelled(), en);
    t.asr.ready({ loadTimeMs: 3, device: 'cpu', backend: 'x', computeType: 'q8_0', speakersOff: { reason: 'failed', message: 'no memory' } } as never);
    t.translation.ready();
    t.turns.ready();
    await t.starting;
    await settle();
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'speaker_labels_off', message: expect.stringContaining('no memory') })]);
    conformant(t.log, en);
  });

  it('labels that stop mid-session are said once; recognition goes on without', async () => {
    const t = await open(labelled(), en);
    t.asr.speakersOff('slow', '6 s behind');
    expect(ofKind(t.log, 'degraded')).toEqual([expect.objectContaining({ code: 'speaker_labels_off' })]);
    say(t, 'Still here.', 1);
    expect(rowsOf(t.log, 'source')).toEqual([{ origin: 'u1', text: 'Still here.', person: undefined }]);
    conformant(t.log, en);
  });
});

describe('the pieces its voice reports', () => {
  it('reports each sentence once with its times', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    t.asr.final('こんにちは');
    t.clock.advance(700);
    t.translation.answer('One. Two.');
    await settle();
    t.clock.advance(300);
    t.tts.say();
    await settle();
    t.clock.advance(200);
    t.tts.say();
    await settle();
    const { ref } = ofKind(t.log, 'audio')[0];
    expect(ofKind(t.log, 'speechPiece')).toEqual([
      { ref, range: [0, 4], receivedAt: 700, freeAt: 700, completeAt: 700, firstAudioAt: 1000 },
      { ref, range: [5, 9], receivedAt: 700, freeAt: 1000, completeAt: 1000, firstAudioAt: 1200 },
    ]);
    conformant(t.log, speaking);
  });

  it('a piece the socket closed over is reported once, though its synthesis answers late', async () => {
    const t = await open(config({ tts: TTS }), speaking);
    t.tts.rejectsOnDispose = false;
    t.asr.final('こんにちは');
    t.translation.answer('One. Two.');
    await settle();
    t.tts.close();
    t.tts.say();
    await settle();
    expect(ofKind(t.log, 'speechPiece')).toEqual([{ ref: expect.any(Number), range: [0, 4], receivedAt: 0, freeAt: 0, completeAt: 0 }]);
    conformant(t.log, speaking);
  });
});
