/**
 * Test support: Local Native's seams driven by hand. Each `init` stays
 * pending until the test settles it; `calls` records the order the adapter
 * initialised them in.
 */
import type { Clock } from '../../lib/contract/clock';
import type { NativeHost, NativeInitReport, NativePlan, NativeStage } from '../../lib/local-inference/native/nativeModels';
import type { LivePartial } from '../../lib/local-inference/native/NativeAsrClient';
import type { AsrRerunStats, VadMarkEvent } from '../../lib/local-inference/native/nativeProtocol';
import type {
  LocalNativeEngines, NativeAsrLike, NativeAsrReady, NativeTranslationLike, NativeTtsLike, NativeTtsReady, NativeTurnsLike,
} from './engines';

interface Deferred<T> { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void }
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const REPORT: NativeInitReport = { loadTimeMs: 3, device: 'cpu', backend: 'ct2', computeType: 'int8' };

export class FakeNativeAsr implements NativeAsrLike {
  onPartialResult: NativeAsrLike['onPartialResult'] = null;
  onResult: NativeAsrLike['onResult'] = null;
  onSpeaker: NativeAsrLike['onSpeaker'] = null;
  onSpeakersOff: NativeAsrLike['onSpeakersOff'] = null;
  onError: NativeAsrLike['onError'] = null;
  onClosed: NativeAsrLike['onClosed'] = null;
  inits: Array<Parameters<NativeAsrLike['init']>[0]> = [];
  fed: Int16Array[] = [];
  marks: string[] = [];
  /** Each mark's `back`, in the order of `marks`. */
  backs: Array<number | undefined> = [];
  /** What reached the sidecar, in order: `audio`, then each mark's event. */
  order: string[] = [];
  flushes = 0;
  disposes = 0;
  flushResult: Promise<void> = Promise.resolve();
  private loading = deferred<NativeAsrReady>();
  constructor(private readonly calls: string[]) {}
  init(o: Parameters<NativeAsrLike['init']>[0]) { this.calls.push('asr'); this.inits.push(o); return this.loading.promise; }
  ready(report: NativeAsrReady = REPORT) { this.loading.resolve(report); }
  failInit(message: string) { this.loading.reject(new Error(message)); }
  feedAudio(pcm: Int16Array) { this.fed.push(new Int16Array(pcm)); this.order.push('audio'); }
  sendVadMark(event: VadMarkEvent, back?: number) { this.marks.push(event); this.backs.push(back); this.order.push(event); }
  flush() { this.flushes++; return this.flushResult; }
  dispose() { this.disposes++; }
  partial(text: string, live?: LivePartial) { if (live) this.onPartialResult?.(text, live); else this.onPartialResult?.(text); }
  final(text: string, extra: { rerun?: AsrRerunStats; durationMs?: number; recognitionTimeMs?: number; seg?: number; piece?: number } = {}) {
    this.onResult?.({ text, durationMs: extra.durationMs ?? 1000, recognitionTimeMs: extra.recognitionTimeMs ?? 100, ...(extra.rerun ? { rerun: extra.rerun } : {}), ...(extra.piece === undefined ? {} : { seg: extra.seg, piece: extra.piece }) });
  }
  speaker(seg: number, piece: number, person: number) { this.onSpeaker?.({ seg, piece }, person); }
  speakersOff(reason: 'slow' | 'failed', message: string) { this.onSpeakersOff?.(reason, message); }
  fail(message: string) { this.onError?.(message); }
  close(message = 'native host disconnected') { this.onClosed?.(message); }
}

export class FakeNativeTranslation implements NativeTranslationLike {
  onPartial: NativeTranslationLike['onPartial'] = null;
  onError: NativeTranslationLike['onError'] = null;
  onClosed: NativeTranslationLike['onClosed'] = null;
  inits: Array<Parameters<NativeTranslationLike['init']>[0]> = [];
  calls: Array<{ text: string; systemPrompt: string; wrapTranscript: boolean; timeoutMs?: number }> = [];
  disposes = 0;
  private loading = deferred<NativeInitReport>();
  private pending: Array<Deferred<{ translatedText: string; inferenceTimeMs: number }>> = [];
  constructor(private readonly order: string[]) {}
  init(o: Parameters<NativeTranslationLike['init']>[0]) { this.order.push('translation'); this.inits.push(o); return this.loading.promise; }
  ready(report: NativeInitReport = { ...REPORT, tokensPerSec: 40 }) { this.loading.resolve(report); }
  failInit(message: string) { this.loading.reject(new Error(message)); }
  translate(text: string, systemPrompt: string, wrapTranscript: boolean, timeoutMs?: number) {
    this.calls.push({ text, systemPrompt, wrapTranscript, ...(timeoutMs === undefined ? {} : { timeoutMs }) });
    const d = deferred<{ translatedText: string; inferenceTimeMs: number }>();
    this.pending.push(d);
    return d.promise;
  }
  /** A `translate_partial` push for the request in flight. */
  stream(text: string) { this.onPartial?.(text); }
  answer(translatedText: string) { this.pending.shift()!.resolve({ translatedText, inferenceTimeMs: 12 }); }
  reject(message: string) { this.pending.shift()!.reject(new Error(message)); }
  dispose() { this.disposes++; }
  close(message = 'native host disconnected') { this.onClosed?.(message); }
}

export class FakeNativeTts implements NativeTtsLike {
  onError: NativeTtsLike['onError'] = null;
  onClosed: NativeTtsLike['onClosed'] = null;
  inits: Array<Parameters<NativeTtsLike['init']>[0]> = [];
  voices: string[] = [];
  references: Array<{ sampleRate: number; transcript?: string }> = [];
  /** When set, the engine refuses the clip (what `sk_tts_set_voice` does for a transcript the card cannot read). */
  refuseReference: Error | null = null;
  spoken: string[] = [];
  disposes = 0;
  private loading = deferred<NativeTtsReady>();
  private pending: Array<{ onChunk?: (pcm: Float32Array) => void; d: Deferred<{ samples: Float32Array; sampleRate: number; generationTimeMs: number }> }> = [];
  constructor(private readonly order: string[]) {}
  init(o: Parameters<NativeTtsLike['init']>[0]) { this.order.push('tts'); this.inits.push(o); return this.loading.promise; }
  ready(over: Partial<NativeTtsReady> = {}) { this.loading.resolve({ sampleRate: 24000, streaming: false, clones: false, ...REPORT, ...over }); }
  failInit(message: string) { this.loading.reject(new Error(message)); }
  setVoice(name: string) { this.voices.push(name); return Promise.resolve(); }
  setReferenceVoice(_audio: Float32Array, sampleRate: number, transcript?: string) { if (this.refuseReference) return Promise.reject(this.refuseReference); this.references.push({ sampleRate, transcript }); return Promise.resolve(); }
  generate(text: string, _speed: number, onChunk?: (pcm: Float32Array) => void) {
    this.spoken.push(text);
    const d = deferred<{ samples: Float32Array; sampleRate: number; generationTimeMs: number }>();
    this.pending.push({ onChunk, d });
    return d.promise;
  }
  /** One-shot: the oldest synthesis answers with this clip. */
  say(samples = new Float32Array(2400).fill(0.1), sampleRate = 24000) { this.pending.shift()!.d.resolve({ samples, sampleRate, generationTimeMs: 5 }); }
  /** Streaming: a chunk for the oldest synthesis. */
  chunk(samples = new Float32Array(1200).fill(0.1)) { this.pending[0].onChunk?.(samples); }
  /** Streaming: the oldest synthesis is done. */
  finish() { this.pending.shift()!.d.resolve({ samples: new Float32Array(0), sampleRate: 24000, generationTimeMs: 7 }); }
  failSpeech(message: string) { this.pending.shift()!.d.reject(new Error(message)); }
  /** Like the real client, a dispose rejects every synthesis in flight; a test clears this to leave one pending. */
  rejectsOnDispose = true;
  dispose() {
    this.disposes++;
    if (this.rejectsOnDispose) for (const p of this.pending.splice(0)) p.d.reject(new Error('native host disconnected'));
  }
  close(message = 'native host disconnected') { this.onClosed?.(message); }
}

export class FakeNativeTurns implements NativeTurnsLike {
  onAudio: NativeTurnsLike['onAudio'] = null;
  onMark: NativeTurnsLike['onMark'] = null;
  onDrained: NativeTurnsLike['onDrained'] = null;
  onError: NativeTurnsLike['onError'] = null;
  inits: Array<Parameters<NativeTurnsLike['init']>[0]> = [];
  fed: Int16Array[] = [];
  begins: number[] = [];
  drains: number[] = [];
  cancels: number[] = [];
  disposes = 0;
  private loading = deferred<void>();
  constructor(private readonly order: string[]) {}
  init(o: Parameters<NativeTurnsLike['init']>[0]) { this.order.push('turns'); this.inits.push(o); return this.loading.promise; }
  ready() { this.loading.resolve(); }
  failInit(message: string) { this.loading.reject(new Error(message)); }
  feed(pcm: Int16Array) { this.fed.push(new Int16Array(pcm)); }
  begin(press: number) { this.begins.push(press); }
  drain(press: number) { this.drains.push(press); }
  cancel(press: number) { this.cancels.push(press); }
  dispose() { this.disposes++; }
  /** The detector's output, in the order the test calls it. */
  audio(pcm: Int16Array) { this.onAudio?.(pcm); }
  mark(event: VadMarkEvent, back?: number) { this.onMark?.(event, back); }
  drained() { this.onDrained?.(); }
  fail(message: string) { this.onError?.(message); }
}

/**
 * One fake per stage, handed to every leg; with `perLeg`, each further call of a stage's factory (the other leg) gets
 * a fake of its own, listed after the first in `asrs`, `translations`, `ttss` and `turnsList`.
 */
export function createFakeNativeEngines(opts: { perLeg?: boolean } = {}) {
  const calls: string[] = [];
  const asr = new FakeNativeAsr(calls);
  const translation = new FakeNativeTranslation(calls);
  const tts = new FakeNativeTts(calls);
  const turns = new FakeNativeTurns(calls);
  const asrs = [asr];
  const translations = [translation];
  const ttss = [tts];
  const turnsList = [turns];
  const taken = { asr: 0, translation: 0, tts: 0, turns: 0 };
  const take = <T>(stage: keyof typeof taken, list: T[], make: () => T): T => {
    if (!opts.perLeg || taken[stage]++ === 0) return list[0];
    const fake = make();
    list.push(fake);
    return fake;
  };
  // The clock each stage's factory was handed: a seam runs on the run's clock (#578 ruling 23).
  const clocks: Partial<Record<'asr' | 'translation' | 'tts', Clock>> = {};
  const engines: LocalNativeEngines = {
    asr: (clock) => { clocks.asr = clock; return take('asr', asrs, () => new FakeNativeAsr(calls)); },
    translation: (clock) => { clocks.translation = clock; return take('translation', translations, () => new FakeNativeTranslation(calls)); },
    tts: (clock) => { clocks.tts = clock; return take('tts', ttss, () => new FakeNativeTts(calls)); },
    turns: () => take('turns', turnsList, () => new FakeNativeTurns(calls)),
  };
  return { engines, asr, translation, tts, turns, asrs, translations, ttss, turnsList, calls, clocks };
}

export function createFakeNativeHost(over: Partial<NativeHost> = {}): NativeHost & { plans: Array<{ stage: NativeStage; plan: NativePlan }> } {
  const plans: Array<{ stage: NativeStage; plan: NativePlan }> = [];
  return {
    plans,
    listVoices: async () => [],
    voiceStore: () => null,
    hardware: async () => null,
    plan: (stage, plan) => { plans.push({ stage, plan }); },
    ...over,
  };
}
