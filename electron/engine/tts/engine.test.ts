// @vitest-environment node
/** The TTS engine (ported from sidecar/tests/test_tts_engine.py): init through the resolver, voices, one-shot and streaming output. */
import '../test/env';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ledgerClaim, ledgerOther, ledgerReset } from '../accel/ledger';
import type { Plan } from '../planner';
import type { OnChunk } from './backend';
import { StreamConverter, dspSeams, restoreDspSeams, toInt16_24kMono } from './dsp';
import { TtsEngine, engineSeams, restoreEngineSeams, type TtsBackendLike } from './engine';

const linear = (pcm: Float32Array, _ch: number, from: number, to: number) => {
  const n = Math.round(pcm.length * to / from);
  return Float32Array.from({ length: n }, (_, i) => pcm[Math.min(pcm.length - 1, Math.floor(i * from / to))]);
};
const plan = (backend: string, ttsFamily = '') => ({ backend, tier: 'cpu', device: 'cpu', computeType: 'fp32', artifact: 'repo', rank: 1, config: { ttsFamily } } as unknown as Plan);
const samplesOf = (pcm: Uint8Array) => pcm.length / 2;

/** Python's _FakeOneShot: 16 kHz, one second of ones. */
const oneShot = (over: Partial<TtsBackendLike> = {}): TtsBackendLike & Record<string, any> => ({
  STREAMING: false, CLONES: false, language: null, builtin: null, unloaded: false,
  setLanguage(this: any, l: string) { this.language = l; },
  setBuiltinVoice(this: any, n: string) { this.builtin = n; },
  listBuiltinVoices: () => ['Ava', 'Bella'],
  generate: async (): Promise<[Float32Array, number, number]> => [new Float32Array(16000).fill(1), 16000, 50],
  unload(this: any) { this.unloaded = true; },
  ...over,
});

/** Python's _FakeStream: 24 kHz, three chunks of 8000 ones. */
const stream = (over: Partial<TtsBackendLike> = {}): TtsBackendLike & Record<string, any> => ({
  STREAMING: true, CLONES: true, voice: null, cancels: 0,
  setVoice(this: any, a: Float32Array, sr: number, refText?: string) { this.voice = [a.length, sr, refText]; },
  setBuiltinVoice() {},
  cancel(this: any) { this.cancels++; },
  generate: async (): Promise<[Float32Array, number, number]> => [new Float32Array(24000).fill(1), 24000, 30],
  generateStream: async (_t: string, _s: number, signal: AbortSignal | undefined, onChunk: OnChunk) => {
    for (let i = 0; i < 3; i++) if (!signal?.aborted) onChunk(new Float32Array(8000).fill(1), 24000, 1);
  },
  unload() {},
  ...over,
});

const stub = (backend: TtsBackendLike, p = plan('fake')) => {
  engineSeams.resolveTts = async () => [p];
  engineSeams.loadMeasured = async () => [backend, p, null, null];
  engineSeams.measureRtfTts = async () => 0.1;
};
const collect = () => {
  const sent: Array<[Record<string, any>, Uint8Array | null | undefined]> = [];
  return { sent, send: async (m: Record<string, any>, b?: Uint8Array | null) => { sent.push([m, b]); } };
};

/** A stream resampler built on `linear`: each chunk to its own length, no tail (enough for lengths and plumbing). */
const linearResampler = (_ch: number, from: number, to: number) => ({
  process: (pcm: Float32Array) => linear(pcm, 1, from, to),
  flush: () => new Float32Array(0),
});
/** A 48 → 24 kHz stream resampler keeping every other frame across calls, with a fixed tail on flush. */
const decimator = (tail = 0) => () => {
  let index = 0;
  return {
    process: (pcm: Float32Array) => Float32Array.from([...pcm].filter(() => index++ % 2 === 0)),
    flush: () => new Float32Array(tail).fill(0.5),
  };
};
const int16 = (b: Uint8Array) => Array.from(new Int16Array(b.buffer, b.byteOffset, b.byteLength / 2));

beforeEach(() => {
  dspSeams.resample = linear;
  dspSeams.resampler = linearResampler;
});
afterEach(() => {
  restoreEngineSeams();
  restoreDspSeams();
});

describe('init', () => {
  it('records the plan and always speaks 24 kHz', async () => {
    stub(oneShot(), plan('fake_oneshot'));
    const eng = new TtsEngine();
    await eng.init('piper-en-amy');
    expect([eng.sampleRate, eng.streaming, eng.clones, eng.resolved!.backend, eng.modelId, eng.isLoaded]).toEqual([24000, false, false, 'fake_oneshot', 'piper-en-amy', true]);
    expect(eng.resolved!.rtf).toBe(0.1);
  });

  it('hands the rtf it measured to the backend, for the one-shot deadline (task #213)', async () => {
    const got: Array<number | null> = [];
    stub(oneShot({ setRtf: (r: number | null) => { got.push(r); } }), plan('fake_oneshot'));
    await new TtsEngine().init('piper-en-amy');
    expect(got).toEqual([0.1]);
  });

  it("reports the plan's family, and none when it has none", async () => {
    stub(oneShot(), plan('fake', 'moss_tts_nano'));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    expect(eng.resolved!.family).toBe('moss_tts_nano');
    stub(oneShot(), plan('fake'));
    await eng.init('piper-en-amy');
    expect('family' in eng.resolved!).toBe(false);
  });

  it('hands the session language to the load itself, so a GPU warm-up speaks it', async () => {
    const b = oneShot();
    stub(b);
    let loadedWith: unknown[] = [];
    engineSeams.loadMeasured = async (plans) => { loadedWith = plans.map((p) => (p.config as { sessionLanguage?: string } | undefined)?.sessionLanguage); return [b, plans[0] ?? plan('fake'), null, null]; };
    await new TtsEngine().init('moss-tts-nano', 'auto', 'ja');
    expect(loadedWith.length).toBeGreaterThan(0);
    expect(loadedWith.every((l) => l === 'ja')).toBe(true);
  });

  it('loads and releases the ledger under its own key, defaulting to tts', async () => {
    ledgerReset();
    const b = oneShot();
    stub(b);
    const keys: string[] = [];
    engineSeams.loadMeasured = async (plans, key) => { keys.push(key); ledgerClaim(key, 5); return [b, plans[0] ?? plan('fake'), null, null]; };
    await new TtsEngine().init('piper-en-amy');
    const leg = new TtsEngine('tts|participant');
    await leg.init('piper-en-amy');
    expect(keys).toEqual(['tts', 'tts|participant']);
    expect(ledgerOther('none')).toBe(10);
    await leg.close();
    expect(ledgerOther('none')).toBe(5);              // only the default key's claim is left
    ledgerReset();
  });

  it('hands the language to the backend; close clears the model', async () => {
    const b = oneShot();
    stub(b);
    const eng = new TtsEngine();
    await eng.init('piper-en-amy', 'auto', 'ja');
    expect(b.language).toBe('ja');
    await eng.close();
    expect([eng.modelId, eng.isLoaded, b.unloaded]).toEqual([null, false, true]);
  });
});

describe('voices', () => {
  it('a clip passes its reference text, empty when none was given', async () => {
    const b = stream();
    stub(b);
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    await eng.setVoice(new Float32Array(2400), 24000);
    expect(b.voice).toEqual([2400, 24000, '']);
    await eng.setVoice(new Float32Array(2400), 24000, 'hello');
    expect(b.voice).toEqual([2400, 24000, 'hello']);
  });

  it('a built-in voice and the listing pass through; a backend without a listing lists none', async () => {
    const b = oneShot();
    stub(b);
    const eng = new TtsEngine();
    await eng.init('piper-en-amy');
    await eng.setBuiltinVoice('Ava');
    expect(b.builtin).toBe('Ava');
    expect(await eng.listBuiltinVoices()).toEqual(['Ava', 'Bella']);
    stub(stream());
    await eng.init('moss-tts-nano');
    expect(await eng.listBuiltinVoices()).toEqual([]);
  });

  it('cancelActive reaches the backend; with nothing loaded it does nothing', async () => {
    const eng = new TtsEngine();
    eng.cancelActive();
    const b = stream();
    stub(b);
    await eng.init('moss-tts-nano');
    eng.cancelActive();
    expect(b.cancels).toBe(1);
  });
});

describe('one-shot output', () => {
  it('is 24 kHz PCM, resampled from the rate the synth actually returned', async () => {
    stub(oneShot({ generate: async () => [new Float32Array(16000).fill(1), 16000, 50] }));
    const eng = new TtsEngine();
    await eng.init('piper-en-amy');
    const [pcm, ms] = await eng.generate('hello');
    expect([Math.abs(samplesOf(pcm) - 24000) <= 2, ms]).toEqual([true, 50]);
  });

  it('a stereo synth is downmixed end to end', async () => {
    const lr = new Float32Array(48000);
    for (let i = 0; i < 24000; i++) { lr[2 * i] = 1; lr[2 * i + 1] = -1; }
    stub(oneShot({ generate: async () => [lr, 24000, 42, 2] }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const [pcm, ms] = await eng.generate('hello');
    const s = new Int16Array(pcm.buffer);
    expect([ms, s.length, Math.max(...s), Math.min(...s)]).toEqual([42, 24000, 0, 0]);
  });
});

describe('streaming output', () => {
  it('chunks, then done with the total', async () => {
    stub(stream());
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'm1');
    expect(sent.map(([m]) => m.type)).toEqual(['tts_chunk', 'tts_chunk', 'tts_chunk', 'tts_done']);
    expect(sent.slice(0, 3).map(([m]) => m.seq)).toEqual([0, 1, 2]);
    expect(sent.slice(0, 3).every(([, b]) => b instanceof Uint8Array && b.length === 16000)).toBe(true);
    expect(sent[3][0]).toMatchObject({ id: 'm1', totalSamples: 24000 });
  });

  it('resamples each chunk at its own rate', async () => {
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => { onChunk(new Float32Array(8000).fill(1), 16000, 1); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'm1');
    expect(Math.abs(sent[0][1]!.length / 2 - 12000)).toBeLessThanOrEqual(2);
  });

  it('an aborted stream sends no chunks, and still closes with tts_done', async () => {
    stub(stream());
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    const controller = new AbortController();
    controller.abort();
    await eng.generateStream('hi', 1, send, controller.signal, 'm2');
    expect(sent.map(([m]) => m.type)).toEqual(['tts_done']);
  });

  it('an abort while sends are queued stops the chunks still waiting', async () => {
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => { for (let i = 0; i < 3; i++) onChunk(new Float32Array(8000).fill(1), 24000, 1); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const controller = new AbortController();
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let doneTotal = -1;
    const send = async (m: Record<string, any>) => { sent.push(m.type); if (m.type === 'tts_done') doneTotal = m.totalSamples; if (sent.length === 1) { controller.abort(); await gate; } };
    const done = eng.generateStream('hi', 1, send, controller.signal, 'q');
    await new Promise((r) => setTimeout(r, 10));
    release();
    await done;
    expect(sent.filter((t) => t === 'tts_chunk')).toHaveLength(1);
    expect(doneTotal).toBe(8000);                                          // only the chunk that was sent counts
  });

  it('ten 80 ms chunks reach the renderer as the first one, then 250 ms blocks', async () => {
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => { for (let i = 0; i < 10; i++) onChunk(new Float32Array(1920).fill(0.25), 24000, 1); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'c');
    expect(sent.filter(([m]) => m.type === 'tts_chunk').map(([, b]) => b!.length / 2)).toEqual([1920, 7680, 7680, 1920]);
    expect(sent.at(-1)![0]).toMatchObject({ type: 'tts_done', totalSamples: 19200 });
  });

  it('an abort drops what is held and the resampler tail (Review Focus 1)', async () => {
    dspSeams.resampler = decimator(40);
    const chunks = [0.1, 0.2, 0.3].map((v) => new Float32Array(8000).fill(v));
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => { for (const c of chunks) onChunk(c, 48000, 1); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const controller = new AbortController();
    const sent: Array<[Record<string, any>, Uint8Array | null | undefined]> = [];
    const send = async (m: Record<string, any>, b?: Uint8Array | null) => { sent.push([m, b]); if (m.type === 'tts_chunk') controller.abort(); };
    await eng.generateStream('hi', 1, send, controller.signal, 'a1');
    expect(sent.map(([m]) => m.type)).toEqual(['tts_chunk', 'tts_done']);
    expect(sent[1][0].totalSamples).toBe(4000);
    // The next sentence starts from its own first chunk: nothing of the cancelled one is carried over.
    const next = collect();
    await eng.generateStream('again', 1, next.send, undefined, 'a2');
    expect(int16(next.sent[0][1]!)).toEqual(int16(new StreamConverter().push(chunks[0], 1, 48000)));
  });

  it('stereo 48 kHz chunks equal the one-shot conversion (Review Focus 3)', async () => {
    dspSeams.resampler = decimator();
    dspSeams.resample = (pcm) => Float32Array.from({ length: Math.ceil(pcm.length / 2) }, (_, i) => pcm[2 * i]);
    const frames = [960, 1, 3001, 4800, 77];
    const whole = new Float32Array(frames.reduce((a, b) => a + b, 0) * 2);
    for (let i = 0; i < whole.length; i++) whole[i] = Math.sin(i / 29) * (i % 2 ? 0.2 : 0.8);
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => {
      let at = 0;
      for (const n of frames) { onChunk(whole.slice(at * 2, (at + n) * 2), 48000, 2); at += n; }
    } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 's');
    const got = sent.filter(([m]) => m.type === 'tts_chunk').flatMap(([, b]) => int16(b!));
    expect(got).toEqual(int16(toInt16_24kMono(whole, 2, 48000)));
  });

  it('a failure sends what is held, then the error', async () => {
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => {
      onChunk(new Float32Array(1000).fill(1), 24000, 1);
      onChunk(new Float32Array(1000).fill(1), 24000, 1);
      throw new Error('decoder blew up');
    } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'f');
    expect(sent.map(([m]) => m.type)).toEqual(['tts_chunk', 'tts_chunk', 'error']);
    expect(sent.slice(0, 2).map(([, b]) => b!.length / 2)).toEqual([1000, 1000]);
  });

  it('a sentence that produced no audio at all is a failed sentence: the error alone, no chunk, no tts_done (native 1.5.1)', async () => {
    stub(stream({ generateStream: async () => { throw new Error('sk_tts_synth: no audio produced'); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'n');
    expect(sent.map(([m]) => m)).toEqual([{ type: 'error', id: 'n', message: 'sk_tts_synth: no audio produced' }]);
  });

  it('a synthesis failure sends an error, not tts_done', async () => {
    stub(stream({ generateStream: async (_t, _s, _sig, onChunk) => { onChunk(new Float32Array(8000).fill(1), 24000, 1); throw new Error('decoder blew up'); } }));
    const eng = new TtsEngine();
    await eng.init('moss-tts-nano');
    const { sent, send } = collect();
    await eng.generateStream('hi', 1, send, undefined, 'm3');
    expect(sent.map(([m]) => m.type)).toEqual(['tts_chunk', 'error']);
    expect(sent[1][0]).toEqual({ type: 'error', id: 'm3', message: 'decoder blew up' });
  });
});
