// @vitest-environment node
/**
 * The ASR handlers (ported from sidecar/tests/test_asr_engine.py): asr_init's two paths and its ready reply, vad_mark,
 * asr_flush, freeing the model when the connection closes; then the engine on a real connection — PCM frames and marks
 * interleaved on one socket, with a transcription that takes 200 ms; then sessions per connection sharing one model.
 */
import '../test/env';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { machine } from '../accel/machine';
import { AsrResult, makeBackend } from '../backends';
import { Conn } from '../conn';
import { setNativeForTests } from '../native';
import type { Plan } from '../planner';
import { attach, createState, handleMessage, type EngineState } from '../server';
import { makeFakeNative, type FakeNative } from '../test/fakeNative';
import { cacheArtifact, freshHfHome } from '../test/hfFixture';
import type { AsrStreamLike, NativeAsrBackend } from './backend';
import { engineSeams, restoreEngineSeams, type AsrBackendLike, type AsrEvent } from './engine';
import { register } from './handlers';
import { restoreSpeakerSeams, speakerSeams } from './speakerModel';
import type { SpeakerStream } from './speakers';

class FakeSocket extends EventEmitter {
  readyState = 1;
  sent: Array<string | Uint8Array> = [];
  send(data: string | Uint8Array, cb?: (err?: Error) => void) {
    this.sent.push(data);
    cb?.();
  }
  message(data: string | Uint8Array) {
    this.emit('message', Buffer.from(data), typeof data !== 'string');
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
  json(): Array<Record<string, any>> {
    return this.sent.filter((s) => typeof s === 'string').map((s) => JSON.parse(String(s)));
  }
}

const pcm = (n: number, value = 0) => new Uint8Array(new Int16Array(n).fill(value).buffer);
const msg = (m: Record<string, unknown>) => JSON.stringify(m);

/** Python's FakeAsr: init answers 33 ms, an end mark and a flush each answer one result. */
class FakeAsr {
  marks: string[] = [];
  backs: Array<number | undefined> = [];
  resolved: Record<string, unknown> | null = null;
  closed = 0;
  async init() { return 33; }
  feed() { return [] as AsrEvent[]; }
  async mark(event: string, back?: number) {
    this.marks.push(event);
    this.backs.push(back);
    return event === 'end' ? [{ type: 'result', text: 'hello', startSample: 0, durationMs: 1000, recognitionTimeMs: 5 }] : [];
  }
  async flush() { return [{ type: 'result', text: 'tail', startSample: 0, durationMs: 100, recognitionTimeMs: 1 }]; }
  close() { this.closed++; }
}

const setup = (engine: unknown = new FakeAsr()) => {
  const state = createState();
  state.makeAsrEngine = () => engine;
  register(state);
  const socket = new FakeSocket();
  const conn = new Conn(socket);
  const call = (m: Record<string, unknown>) => handleMessage(state, msg(m), null, conn);
  return { state, socket, conn, call, engine: engine as FakeAsr };
};

afterEach(() => {
  restoreEngineSeams();
  setNativeForTests(null);
});

describe('asr_init', () => {
  it('routes the binary frames and answers ready', async () => {
    const { conn, call } = setup();
    expect((await call({ type: 'asr_init', id: 1, language: 'en' }))[0]).toEqual({ type: 'ready', id: 1, loadTimeMs: 33 });
    expect(typeof conn.ctx.get('on_binary')).toBe('function');
  });

  it('ignores the stale vad* fields', async () => {
    const { call } = setup();
    const [reply] = await call({ type: 'asr_init', id: 1, model: 'sense-voice', vadThreshold: 0.3, vadMinSilenceDuration: 1.4, vadMinSpeechDuration: 0.4 });
    expect(reply?.type).toBe('ready');
  });

  it('carries the resolved plan when the engine has one, and only then', async () => {
    const eng = new FakeAsr();
    eng.init = async () => { eng.resolved = { backend: 'ctranslate2', device: 'vulkan', computeType: 'float16' }; return 33; };
    const [reply] = await setup(eng).call({ type: 'asr_init', id: 1 });
    expect(reply).toEqual({ type: 'ready', id: 1, loadTimeMs: 33, backend: 'ctranslate2', device: 'vulkan', computeType: 'float16' });
    expect((await setup().call({ type: 'asr_init', id: 2 }))[0]).toEqual({ type: 'ready', id: 2, loadTimeMs: 33 });
  });

  it('asks for speaker labels only when told to, and runs without them, saying why, when it cannot have them', async () => {
    const eng = new FakeAsr() as FakeAsr & Record<string, any>;
    const streams: SpeakerStream[] = [];
    eng.labelSpeakers = (s: SpeakerStream) => { streams.push(s); };
    const { socket, call } = setup(eng);
    speakerSeams.probe = () => machine({ os: 'Linux', arch: 'x86_64', cpuCores: 8, appleSilicon: false, installed: new Set(), fingerprint: 't' });
    try {
      expect((await call({ type: 'asr_init', id: 1 }))[0]).toEqual({ type: 'ready', id: 1, loadTimeMs: 33 });
      expect((await call({ type: 'asr_init', id: 2, speakers: true }))[0]).toEqual({
        type: 'ready', id: 2, loadTimeMs: 33, speakersOff: { reason: 'unavailable', message: 'speaker labels need a GPU' },
      });
      expect(streams).toEqual([]);

      const stream = { feed: async () => ({ processedMs: 0, turns: [] }), close() {} };
      speakerSeams.probe = () => machine({ os: 'Darwin', arch: 'arm64', cpuCores: 8, appleSilicon: true, installed: new Set(['native_diar']), fingerprint: 't', tcKinds: ['cpu', 'metal'] });
      speakerSeams.cached = () => true;
      speakerSeams.loadMeasured = (async (plans: unknown[]) => [{ openStream: async () => stream, unload() {} }, plans[0], null, null]) as unknown as typeof speakerSeams.loadMeasured;
      expect((await call({ type: 'asr_init', id: 3, speakers: true }))[0]).toEqual({ type: 'ready', id: 3, loadTimeMs: 33, speakersDevice: 'metal' });
      expect(streams).toEqual([stream]);
      // What the labels say on their own goes out on the same connection.
      eng.onEvents([{ type: 'speaker', seg: 1, piece: 0, person: 2 }]);
      await vi.waitFor(() => expect(socket.json()).toContainEqual({ type: 'speaker', seg: 1, piece: 0, person: 2 }));
    } finally {
      restoreSpeakerSeams();
    }
  });

  it('a streaming model takes the streaming path: one load, the loop started, the pin handed to the pre-check', async () => {
    const started: Record<string, unknown> = {};
    const eng = {
      resolved: { backend: 'voxtral_realtime', device: 'vulkan', computeType: 'bfloat16' },
      resolvesToStreaming: async (_m: string | null, _d: string | null, pin?: string | null) => { started.pin = pin; return true; },
      initStreaming: async (model: string | null, _l: string, _r: number, device: string) => { started.init = { model, device }; return 0; },
      init: async () => { started.offline = true; return 0; },
      feed: () => [],
      feedStream: (b: Uint8Array | null) => { started.fed = b; return []; },
      runStream: async () => { started.task = true; },
    };
    const { conn, call } = setup(eng);
    const [reply] = await call({ type: 'asr_init', id: 1, model: 'voxtral-mini-4b-realtime', language: 'en', device: 'vulkan', variant: 'q8_0' });
    expect([reply?.type, reply?.id]).toEqual(['ready', 1]);
    await conn.ctx.get('stream_task');
    expect(started).toMatchObject({ task: true, pin: 'q8_0', init: { model: 'voxtral-mini-4b-realtime', device: 'vulkan' } });
    expect('offline' in started).toBe(false);
    (conn.ctx.get('on_binary') as (b: Uint8Array) => unknown)(new Uint8Array(2));
    expect(started.fed).toBeInstanceOf(Uint8Array);                    // frames go to feedStream
  });

  it('asr_init passes partials to the engine', async () => {
    const seen: unknown[][] = [];
    const eng = { resolvesToStreaming: async () => false, init: async (...args: unknown[]) => { seen.push(args); return 1; }, feed: () => [] };
    const { call } = setup(eng);
    await call({ type: 'asr_init', id: 1, model: 'sense-voice', language: 'en', device: 'cpu', variant: 'q8_0', partials: true });
    await call({ type: 'asr_init', id: 2, model: 'sense-voice' });
    expect(seen).toEqual([['sense-voice', 'en', 24000, 'cpu', 'q8_0', true, null], ['sense-voice', '', 24000, 'auto', null, false, null]]);
  });

  it('asr_init passes a known transcript style to the engine, and nothing else', async () => {
    const seen: unknown[] = [];
    const eng = { resolvesToStreaming: async () => false, init: async (...args: unknown[]) => { seen.push(args[6]); return 1; }, feed: () => [] };
    const { call } = setup(eng);
    for (const transcriptStyle of ['clean', 'verbatim', 'tidy', 2, undefined]) {
      await call({ type: 'asr_init', id: 1, model: 'cohere-transcribe-2.0-nano', ...(transcriptStyle === undefined ? {} : { transcriptStyle }) });
    }
    expect(seen).toEqual(['clean', 'verbatim', null, null, null]);
  });

  it('a streaming model gets the transcript style too', async () => {
    let style: unknown;
    const eng = {
      resolvesToStreaming: async () => true,
      initStreaming: async (...args: unknown[]) => { style = args[5]; return 0; },
      init: async () => 0, feed: () => [], feedStream: () => [], runStream: async () => {},
    };
    const { call } = setup(eng);
    await call({ type: 'asr_init', id: 1, model: 'voxtral-mini-4b-realtime', transcriptStyle: 'clean' });
    expect(style).toBe('clean');
  });

  it('an offline model loads once, with no streaming loop', async () => {
    let inits = 0;
    const fed: Uint8Array[] = [];
    const eng = { resolvesToStreaming: async () => false, init: async () => { inits++; return 42; }, feed: (b: Uint8Array) => { fed.push(b); return []; } };
    const { conn, call } = setup(eng);
    expect((await call({ type: 'asr_init', id: 2, model: 'sense-voice', language: 'ja', device: 'auto' }))[0]).toEqual({ type: 'ready', id: 2, loadTimeMs: 42 });
    expect(inits).toBe(1);
    expect(conn.ctx.get('stream_task')).toBeUndefined();
    (conn.ctx.get('on_binary') as (b: Uint8Array) => unknown)(new Uint8Array(2));
    expect(fed).toHaveLength(1);                                       // frames go to feed
  });
});

describe('vad_mark and asr_flush', () => {
  it('vad_mark reaches the engine, answers nothing, and pushes an end mark\'s result', async () => {
    const { socket, call, engine } = setup();
    await call({ type: 'asr_init', id: 1 });
    expect((await call({ type: 'vad_mark', event: 'start' }))[0]).toBeNull();
    expect((await call({ type: 'vad_mark', event: 'end' }))[0]).toBeNull();
    expect(engine.marks).toEqual(['start', 'end']);
    await vi.waitFor(() => expect(socket.json().some((m) => m.text === 'hello')).toBe(true));
  });

  it('vad_mark carries back to the engine', async () => {
    const { call, engine } = setup();
    await call({ type: 'asr_init', id: 1 });
    await call({ type: 'vad_mark', event: 'end', back: 8000 });
    await call({ type: 'vad_mark', event: 'end', back: 'x' });
    expect(engine.backs).toEqual([8000, undefined]);
  });

  it('asr_flush pushes what is left, then answers ok', async () => {
    const { socket, call } = setup();
    await call({ type: 'asr_init', id: 1 });
    expect((await call({ type: 'asr_flush', id: 2 }))[0]).toEqual({ type: 'ok', id: 2 });
    expect(socket.json().some((m) => m.text === 'tail')).toBe(true);
  });
});

describe('closing the connection', () => {
  it('frees the model of an offline session', async () => {
    const state = createState();
    const eng = new FakeAsr();
    state.makeAsrEngine = () => eng;
    register(state);
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(msg({ type: 'asr_init', id: 1, model: 'm' }));
    await h.settled();
    socket.close();
    await h.done;
    expect(eng.closed).toBe(1);
  });

  it('frees the model of a streaming session and ends its loop', async () => {
    const state = createState();
    let closed = 0;
    let stopLoop!: () => void;
    let loopDone = false;
    state.makeAsrEngine = () => ({
      resolvesToStreaming: async () => true,
      initStreaming: async () => 5,
      init: async () => 0,
      feed: () => [],
      feedStream: () => [],
      runStream: async () => { await new Promise<void>((r) => { stopLoop = r; }); loopDone = true; },
      close: () => { closed++; stopLoop(); },
    });
    register(state);
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(msg({ type: 'asr_init', id: 1, model: 'voxtral-mini-4b-realtime', device: 'vulkan' }));
    await h.settled();
    socket.close();
    await h.done;
    expect([closed, loopDone]).toEqual([1, true]);
  });
});

describe('the inits queue', () => {
  const connect = (state: EngineState) => {
    const socket = new FakeSocket();
    return { socket, h: attach(state, socket, () => {}) };
  };

  it('a queued asr_init whose connection has closed loads nothing', async () => {
    const state = createState();
    let inits = 0;
    let closed = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    state.makeAsrEngine = () => ({ init: async () => { inits++; if (inits === 1) await gate; return 1; }, feed: () => [], close: () => { closed++; } });
    register(state);
    const a = connect(state);
    const b = connect(state);
    a.socket.message(msg({ type: 'asr_init', id: 1 }));
    b.socket.message(msg({ type: 'asr_init', id: 1 }));
    await new Promise((r) => setTimeout(r, 10));
    b.socket.close();
    release();
    await Promise.all([a.h.settled(), b.h.done]);
    expect(inits).toBe(1);
    expect(closed).toBe(0);                                             // nothing was unloaded on the owner's behalf
    a.socket.close();
    await a.h.done;
  });

  it('two inits at once load one after the other', async () => {
    const state = createState();
    let running = 0;
    let maxRunning = 0;
    state.makeAsrEngine = () => ({
      feed: () => [], close: () => {},
      init: async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 30)); running--; return 1; },
    });
    register(state);
    const a = connect(state);
    const b = connect(state);
    a.socket.message(msg({ type: 'asr_init', id: 1 }));
    b.socket.message(msg({ type: 'asr_init', id: 1 }));
    await Promise.all([a.h.settled(), b.h.settled()]);
    expect(maxRunning).toBe(1);
    a.socket.close(); b.socket.close();
    await Promise.all([a.h.done, b.h.done]);
  });
});

describe('a real engine on one connection', () => {
  const REF = 'handy-computer/SenseVoiceSmall-gguf/SenseVoiceSmall-Q8_0.gguf';
  let fake: FakeNative;
  let cleanupHf: () => void = () => {};

  /** A real AsrEngine whose resolver loads native_asr from the fake addon, its run taking `runDelayMs`. */
  const realEngine = (runDelayMs: number) => {
    cleanupHf = freshHfHome();
    cacheArtifact(REF);
    fake = makeFakeNative({ devices: [{ kind: 'cpu' }], asr: { runDelayMs, text: 'heard' } });
    setNativeForTests(fake);
    const plan = { backend: 'native_asr', tier: 'cpu', device: 'cpu', computeType: 'q8_0', artifact: REF, rank: 1 } as unknown as Plan;
    engineSeams.resolve = async () => [plan];
    engineSeams.loadMeasured = async () => {
      const b = makeBackend('native_asr') as NativeAsrBackend;
      await b.load(REF, 'cpu', 'q8_0');
      return [b, plan, null, null];
    };
    engineSeams.measureRtf = async () => null;
    const state: EngineState = createState();
    register(state);                                                // each connection's session: a real AsrEngine on the pool
    const socket = new FakeSocket();
    return { state, socket, h: attach(state, socket, () => {}) };
  };
  afterEach(() => cleanupHf());

  /** The distinct int16 values of a run's audio, in order of first appearance. */
  const valuesOf = (pcmF32: Float32Array) => [...new Set(Array.from(pcmF32, (v) => Math.round(v * 32768)))];

  it('feeds while a transcription is running, and handles every frame in order', async () => {
    const { socket, h } = realEngine(200);
    socket.message(msg({ type: 'asr_init', id: 1, sampleRate: 16000 }));
    await h.settled();
    const t0 = Date.now();
    socket.message(msg({ type: 'vad_mark', event: 'start' }));
    socket.message(pcm(1600, 100));
    socket.message(msg({ type: 'vad_mark', event: 'end' }));       // the first transcription starts: 200 ms
    socket.message(pcm(1600, 200));                                 // sent meanwhile
    socket.message(pcm(1600, 250));
    socket.message(msg({ type: 'vad_mark', event: 'start' }));
    socket.message(pcm(1600, 300));
    socket.message(msg({ type: 'vad_mark', event: 'end' }));
    await h.settled();
    expect(Date.now() - t0).toBeLessThan(150);                      // nothing waited for the transcription
    const model = fake.asrModels[0];
    expect(model.runs).toHaveLength(1);                             // the second is queued behind the first
    await vi.waitFor(() => expect(socket.json().filter((m) => m.type === 'result')).toHaveLength(2), { timeout: 2000 });
    expect(model.runs.map((r) => valuesOf(r.pcm))).toEqual([[100], [200, 250, 300]]);
    const results = socket.json().filter((m) => m.type === 'result');
    expect(results.map((r) => r.startSample)).toEqual([0, 1600]);  // in cut order
    socket.close();
    await h.done;
    expect(model.unloaded).toBe(true);
  });

  it('cuts at the vad_mark between the frames it arrived between', async () => {
    const { socket, h } = realEngine(0);
    socket.message(msg({ type: 'asr_init', id: 1, sampleRate: 16000 }));
    socket.message(pcm(1600, 1));                                   // before the start: the pre-roll
    socket.message(msg({ type: 'vad_mark', event: 'start' }));
    socket.message(pcm(1600, 2));
    socket.message(pcm(1600, 3));
    socket.message(msg({ type: 'vad_mark', event: 'end' }));
    socket.message(pcm(1600, 4));                                   // after the end: the next segment's pre-roll
    socket.message(msg({ type: 'vad_mark', event: 'start' }));
    socket.message(pcm(1600, 5));
    socket.message(msg({ type: 'vad_mark', event: 'end' }));
    socket.message(msg({ type: 'asr_flush', id: 2 }));
    await h.settled();
    expect(fake.asrModels[0].runs.map((r) => valuesOf(r.pcm))).toEqual([[1, 2, 3], [4, 5]]);
    const out = socket.json();
    expect(out.filter((m) => m.type === 'result').map((m) => m.text)).toEqual(['heard', 'heard']);
    expect(out.at(-1)).toEqual({ type: 'ok', id: 2 });               // flush answers after both results
    socket.close();
    await h.done;
  });
});

describe('sessions per connection, sharing loaded models', () => {
  const connect = (state: EngineState) => {
    const socket = new FakeSocket();
    return { socket, h: attach(state, socket, () => {}) };
  };
  const resultsOf = (socket: FakeSocket) => socket.json().filter((m) => m.type === 'result').map((m) => m.text);

  /** An offline model: each run answers in the language it was given. */
  class LangBackend implements AsrBackendLike {
    languages: Array<string | null> = [];
    unloads = 0;
    async transcribe(_samples: Float32Array, language: string | null) {
      this.languages.push(language);
      return new AsrResult(`heard in ${language}`);
    }
    unload() { this.unloads++; }
  }

  /**
   * A stream that counts what it was fed; it ends with its language. `closed`: abandoned by the engine. `refused`: the
   * library refused its open (no session for it), which the addon reports on the stream's first call, as NativeStream
   * does: it dies (`aborted`) and takes nothing more. `gate`: its open is answered only once that settles.
   */
  class RecordingStream implements AsrStreamLike {
    fed = 0;
    closed = false;
    aborted = false;
    error: unknown = null;
    constructor(readonly language: string | null, private readonly refused: string | null = null, private readonly gate: Promise<void> | null = null) {}
    async opened() {
      if (this.gate) await this.gate;
      if (this.refused === null) return;
      this.die();
      throw new Error(this.refused);
    }
    feed(samples: Float32Array) {
      if (this.aborted) return;
      if (this.refused !== null) this.die();
      else this.fed += samples.length;
    }
    drain() { return [] as string[]; }
    end() { return `said in ${this.language}`; }
    abort() { this.closed = true; }
    private die() {
      this.error = new Error(this.refused!);
      this.aborted = true;
      this.closed = true;
    }
  }

  /** A streaming model: every stream it opens is kept. `refuse`: the error a stream's open gets, by its language. */
  class StreamBackend implements AsrBackendLike {
    readonly STREAMING = true;
    streams: RecordingStream[] = [];
    unloads = 0;
    refuse: (language: string | null) => string | null = () => null;
    /** While set, every open waits for it. */
    gate: Promise<void> | null = null;
    async transcribe() { return new AsrResult(''); }
    openStream(language: string | null) {
      const s = new RecordingStream(language, this.refuse(language), this.gate);
      this.streams.push(s);
      return s;
    }
    unload() { this.unloads++; }
  }

  const OOM = 'sk_asr_stream_open: session: out of memory (status -6)';

  /** Every resolve answers one plan on `backendName`, every load answers `backend`; returns the load count. */
  const oneModel = (backend: AsrBackendLike, backendName: string) => {
    let loads = 0;
    const p = { backend: backendName, tier: 'cpu', device: 'cpu', computeType: 'q8_0', artifact: 'org/repo/m.gguf', rank: 1 } as unknown as Plan;
    engineSeams.resolve = async () => [p];
    engineSeams.makeBackend = (name) => ({ STREAMING: name === 'native_asr_stream' });
    engineSeams.loadMeasured = async (plans) => { loads++; return [backend, plans[0], null, null]; };
    engineSeams.measureRtf = async () => null;
    return () => loads;
  };

  const init = (language: string, model = 'sense-voice') => msg({ type: 'asr_init', id: 1, model, language, sampleRate: 16000 });

  /**
   * Resolve answers a plan on one artifact until a load has run, then a plan on another (a device's free memory moved
   * the pick): a second request for the same model, device and pin must take the first load, not resolve again. Every
   * load makes a new backend with `make`; returns the load count.
   */
  const planThenAnother = (make: () => AsrBackendLike, backendName: string) => {
    let loads = 0;
    const plan = (artifact: string) => ({ backend: backendName, tier: 'cpu', device: 'cpu', computeType: 'q8_0', artifact, rank: 1 } as unknown as Plan);
    engineSeams.resolve = async () => [plan(loads === 0 ? 'org/repo/a.gguf' : 'org/repo/b.gguf')];
    engineSeams.makeBackend = (name) => ({ STREAMING: name === 'native_asr_stream' });
    engineSeams.loadMeasured = async (plans) => { loads++; return [make(), plans[0], null, null]; };
    engineSeams.measureRtf = async () => null;
    return () => loads;
  };

  for (const [kind, backendName, model, make] of [
    ['offline', 'native_asr', 'sense-voice', () => new LangBackend()],
    ['streaming', 'native_asr_stream', 'voxtral-mini-4b-realtime', () => new StreamBackend()],
  ] as const) {
    it(`a second connection asking for the same ${kind} model takes the first load, even when resolve would now pick another plan`, async () => {
      const state = createState();
      register(state);
      const loads = planThenAnother(make, backendName);
      const a = connect(state);
      const b = connect(state);
      a.socket.message(init('en', model));
      await a.h.settled();
      b.socket.message(init('ja', model));
      await b.h.settled();
      expect(loads()).toBe(1);
      expect([a.socket.json(), b.socket.json()]).toEqual([[expect.objectContaining({ type: 'ready' })], [expect.objectContaining({ type: 'ready' })]]);
      a.socket.close();
      b.socket.close();
      await Promise.all([a.h.done, b.h.done]);
    });
  }

  it('two connections with the same offline model share one load, and each result is in its own language', async () => {
    const state = createState();
    register(state);
    const backend = new LangBackend();
    const loads = oneModel(backend, 'native_asr');
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en'));
    b.socket.message(init('ja'));
    await Promise.all([a.h.settled(), b.h.settled()]);
    for (const { socket } of [a, b]) {
      socket.message(msg({ type: 'vad_mark', event: 'start' }));
      socket.message(pcm(1600, 1));
      socket.message(msg({ type: 'vad_mark', event: 'end' }));
      socket.message(msg({ type: 'asr_flush', id: 2 }));
    }
    await Promise.all([a.h.settled(), b.h.settled()]);
    expect(loads()).toBe(1);
    expect([resultsOf(a.socket), resultsOf(b.socket)]).toEqual([['heard in en'], ['heard in ja']]);
    expect([...backend.languages].sort()).toEqual(['en', 'ja']);
    a.socket.close();
    b.socket.close();
    await Promise.all([a.h.done, b.h.done]);
    expect(backend.unloads).toBe(1);
  });

  it('two connections with the same streaming model share one load, each with its own stream', async () => {
    const state = createState();
    register(state);
    const backend = new StreamBackend();
    const loads = oneModel(backend, 'native_asr_stream');
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en', 'voxtral-mini-4b-realtime'));
    b.socket.message(init('ja', 'voxtral-mini-4b-realtime'));
    await Promise.all([a.h.settled(), b.h.settled()]);
    expect([loads(), backend.streams.map((s) => s.language)]).toEqual([1, ['en', 'ja']]);
    a.socket.message(pcm(1600, 1));
    b.socket.message(pcm(3200, 1));
    await vi.waitFor(() => expect(backend.streams.map((s) => s.fed)).toEqual([1600, 3200]));
    a.socket.close();
    b.socket.close();
    await Promise.all([a.h.done, b.h.done]);
    expect(backend.unloads).toBe(1);
  });

  it('asr_init on a streaming model answers ready only once its stream holds its session', async () => {
    const state = createState();
    register(state);
    const backend = new StreamBackend();
    oneModel(backend, 'native_asr_stream');
    let answer!: () => void;
    backend.gate = new Promise<void>((r) => { answer = r; });
    const a = connect(state);
    a.socket.message(init('en', 'voxtral-mini-4b-realtime'));
    await vi.waitFor(() => expect(backend.streams).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 10));
    expect(a.socket.json()).toEqual([]);                             // no ready while the open is not answered
    answer();
    await a.h.settled();
    expect(a.socket.json()).toEqual([expect.objectContaining({ type: 'ready', id: 1 })]);
    a.socket.close();
    await a.h.done;
  });

  it('a second streaming connection whose stream gets no session answers its asr_init with an error, and the first goes on', async () => {
    const state = createState();
    register(state);
    const backend = new StreamBackend();
    const loads = oneModel(backend, 'native_asr_stream');
    backend.refuse = (language) => (language === 'ja' ? OOM : null);
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en', 'voxtral-mini-4b-realtime'));
    await a.h.settled();
    b.socket.message(init('ja', 'voxtral-mini-4b-realtime'));
    await b.h.settled();
    expect(a.socket.json()).toEqual([expect.objectContaining({ type: 'ready', id: 1 })]);
    expect(b.socket.json()).toEqual([{ type: 'error', id: 1, message: expect.stringMatching(/out of memory/) }]);
    expect(backend.streams.map((s) => [s.language, s.closed])).toEqual([['en', false], ['ja', true]]);
    a.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    a.socket.message(pcm(1600, 1));
    a.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    await vi.waitFor(() => expect(resultsOf(a.socket)).toEqual(['said in en']));
    b.socket.close();
    await b.h.done;
    expect([loads(), backend.unloads]).toEqual([1, 0]);              // b let go of its reference: a still holds the model
    a.socket.close();
    await a.h.done;
    expect(backend.unloads).toBe(1);
  });

  it("a connection whose further streams get no session is told once and waits for its next start mark; the other connection's stream goes on", async () => {
    const state = createState();
    register(state);
    const backend = new StreamBackend();
    oneModel(backend, 'native_asr_stream');
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en', 'voxtral-mini-4b-realtime'));
    b.socket.message(init('ja', 'voxtral-mini-4b-realtime'));
    await Promise.all([a.h.settled(), b.h.settled()]);
    backend.refuse = (language) => (language === 'ja' ? OOM : null);   // from now on b's streams get no session
    const opensOf = (language: string) => backend.streams.filter((s) => s.language === language).length;
    const errorsOf = (socket: FakeSocket) => socket.json().filter((m) => m.type === 'error');
    // b's utterance ends: its stream is cut and another opens, which dies on its first frame, as does the next one.
    b.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    b.socket.message(pcm(1600, 1));
    b.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    for (let i = 0; i < 6; i++) {
      b.socket.message(pcm(1600, 1));
      a.socket.message(pcm(1600, 1));
    }
    b.socket.message(msg({ type: 'vad_mark', event: 'start' }));       // the next start mark tries once more
    await vi.waitFor(() => expect(opensOf('ja')).toBe(4));
    await new Promise((r) => setTimeout(r, 10));
    expect(opensOf('ja')).toBe(4);                                     // init's, the cut's reopen, one salvage, the start's
    expect(resultsOf(b.socket)).toEqual(['said in ja']);
    expect(errorsOf(b.socket)).toEqual([{ type: 'error', message: expect.stringMatching(/out of memory/) }]);
    // a's stream heard every frame and still cuts its utterances.
    a.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    a.socket.message(pcm(1600, 1));
    a.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    await vi.waitFor(() => expect(resultsOf(a.socket)).toEqual(['said in en']));
    expect([opensOf('en'), backend.streams[0].fed, errorsOf(a.socket)]).toEqual([2, 7 * 1600, []]);
    a.socket.close();
    b.socket.close();
    await Promise.all([a.h.done, b.h.done]);
  });

  it("one session closing keeps the shared model and the other session's stream", async () => {
    const state = createState();
    register(state);
    const backend = new StreamBackend();
    oneModel(backend, 'native_asr_stream');
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en', 'voxtral-mini-4b-realtime'));
    b.socket.message(init('ja', 'voxtral-mini-4b-realtime'));
    await Promise.all([a.h.settled(), b.h.settled()]);
    a.socket.close();
    await a.h.done;
    expect(backend.unloads).toBe(0);
    expect(backend.streams.map((s) => s.closed)).toEqual([true, false]);
    b.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    b.socket.message(pcm(1600, 1));
    b.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    await vi.waitFor(() => expect(resultsOf(b.socket)).toEqual(['said in ja']));
    expect(backend.streams[1].fed).toBe(1600);
    b.socket.close();
    await b.h.done;
    expect(backend.unloads).toBe(1);
  });

  /** A plan per model id (artifact = the id); every load makes a LangBackend and notes which earlier ones had unloaded. */
  const modelPerId = () => {
    const made: LangBackend[] = [];
    const unloadedAtLoad: number[][] = [];
    const resolved: string[] = [];
    engineSeams.resolve = async (modelId) => {
      resolved.push(modelId);
      return [{ backend: 'native_asr', tier: 'cpu', device: 'cpu', computeType: 'q8_0', artifact: `org/${modelId}.gguf`, rank: 1 } as unknown as Plan];
    };
    engineSeams.makeBackend = () => ({ STREAMING: false });
    engineSeams.loadMeasured = async (plans) => {
      unloadedAtLoad.push(made.map((b) => b.unloads));
      const b = new LangBackend();
      made.push(b);
      return [b, plans[0], null, null];
    };
    engineSeams.measureRtf = async () => null;
    return { made, unloadedAtLoad, resolved };
  };

  it('a re-init with a different model unloads the old one before the new one loads, and plans again after', async () => {
    const state = createState();
    register(state);
    const m = modelPerId();
    const a = connect(state);
    a.socket.message(init('en', 'sense-voice'));
    await a.h.settled();
    a.socket.message(init('en', 'whisper-base'));
    await a.h.settled();
    expect(m.unloadedAtLoad).toEqual([[], [1]]);                    // the old model was gone when the new one loaded
    // Each init first asks whether its model streams (one resolve), then plans; the second plans again after the drop.
    expect(m.resolved).toEqual(['sense-voice', 'sense-voice', 'whisper-base', 'whisper-base', 'whisper-base']);
    expect(a.socket.json().map((x) => x.type)).toEqual(['ready', 'ready']);
    a.socket.close();
    await a.h.done;
    expect(m.made.map((b) => b.unloads)).toEqual([1, 1]);
  });

  it('a re-init with a different model keeps the old one while the other leg holds it', async () => {
    const state = createState();
    register(state);
    const m = modelPerId();
    const a = connect(state);
    const b = connect(state);
    a.socket.message(init('en', 'sense-voice'));
    await a.h.settled();
    b.socket.message(init('ja', 'sense-voice'));
    await b.h.settled();
    a.socket.message(init('en', 'whisper-base'));
    await a.h.settled();
    expect(m.unloadedAtLoad).toEqual([[], [0]]);
    expect(m.made.map((x) => x.unloads)).toEqual([0, 0]);
    b.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    b.socket.message(pcm(1600, 1));
    b.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    b.socket.message(msg({ type: 'asr_flush', id: 2 }));
    await b.h.settled();
    expect(resultsOf(b.socket)).toEqual(['heard in ja']);
    a.socket.close();
    b.socket.close();
    await Promise.all([a.h.done, b.h.done]);
    expect(m.made.map((x) => x.unloads)).toEqual([1, 1]);
  });

  it("a new connection's init before the old one's close keeps one load", async () => {
    const state = createState();
    register(state);
    const backend = new LangBackend();
    const loads = oneModel(backend, 'native_asr');
    const a = connect(state);
    a.socket.message(init('en'));
    await a.h.settled();
    const b = connect(state);
    b.socket.message(init('ja'));                                    // a window reload: the new socket inits
    a.socket.close();                                                // as the old one closes
    await Promise.all([b.h.settled(), a.h.done]);
    expect([loads(), backend.unloads]).toEqual([1, 0]);
    b.socket.message(msg({ type: 'vad_mark', event: 'start' }));
    b.socket.message(pcm(1600, 1));
    b.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    b.socket.message(msg({ type: 'asr_flush', id: 2 }));
    await b.h.settled();
    expect(resultsOf(b.socket)).toEqual(['heard in ja']);
    b.socket.close();
    await b.h.done;
    expect([loads(), backend.unloads]).toEqual([1, 1]);
  });

  it('a second asr_init on one connection closes its session without waiting for the unload, and starts a new one', async () => {
    const state = createState();
    const made: Array<{ closes: unknown[]; fed: number }> = [];
    state.makeAsrEngine = () => {
      const eng = {
        closes: [] as unknown[], fed: 0,
        resolvesToStreaming: async () => false, init: async () => 1,
        feed: () => { eng.fed++; return []; },
        close: (opts?: unknown) => { eng.closes.push(opts); },
      };
      made.push(eng);
      return eng;
    };
    register(state);
    const a = connect(state);
    a.socket.message(init('en'));
    a.socket.message(init('ja'));
    a.socket.message(pcm(160));
    await a.h.settled();
    expect(made.map((e) => [e.closes, e.fed])).toEqual([[[{ waitUnload: false }], 0], [[], 1]]);
    a.socket.close();
    await a.h.done;
    expect(made.map((e) => e.closes.length)).toEqual([1, 1]);        // the connection's close closes only the current one
  });

  it("a replaced session's pending result or error is dropped; the new session's results still arrive", async () => {
    const state = createState();
    const ends: Array<{ resolve: (e: AsrEvent[]) => void; reject: (e: unknown) => void }> = [];
    state.makeAsrEngine = () => ({
      resolvesToStreaming: async () => false, init: async () => 1,
      feed: () => [],
      mark: (event: string) => (event === 'end'
        ? new Promise<AsrEvent[]>((resolve, reject) => { ends.push({ resolve, reject }); })
        : []),
      close: () => {},
    });
    register(state);
    const a = connect(state);
    a.socket.message(init('en'));
    a.socket.message(msg({ type: 'vad_mark', event: 'end' }));       // a slow English final
    a.socket.message(msg({ type: 'vad_mark', event: 'end' }));       // and another that will fail
    await a.h.settled();
    a.socket.message(init('ja'));
    a.socket.message(msg({ type: 'vad_mark', event: 'end' }));
    await a.h.settled();
    ends[0].resolve([{ type: 'result', text: 'old english', durationMs: 1000, recognitionTimeMs: 100 }]);
    ends[1].reject(new Error('old failure'));
    ends[2].resolve([{ type: 'result', text: 'new japanese', durationMs: 1000, recognitionTimeMs: 100 }]);
    await vi.waitFor(() => expect(resultsOf(a.socket)).toEqual(['new japanese']));
    await new Promise((r) => setTimeout(r, 10));
    expect(resultsOf(a.socket)).toEqual(['new japanese']);
    expect(a.socket.json().filter((m) => m.type === 'error')).toEqual([]);
    a.socket.close();
    await a.h.done;
  });

  it('asr_init without a connection is refused with an error', async () => {
    const state = createState();
    state.makeAsrEngine = () => { throw new Error('no engine should be made'); };
    register(state);
    const [reply] = await handleMessage(state, init('en'));
    expect(reply).toEqual({ type: 'error', id: 1, message: 'asr_init needs a connection' });
  });

  it('asr_flush and vad_mark on a connection with no session answer as before', async () => {
    const state = createState();
    let made = 0;
    state.makeAsrEngine = () => { made++; return new FakeAsr(); };
    register(state);
    const { call } = (() => {
      const conn = new Conn(new FakeSocket());
      return { call: (m: Record<string, unknown>) => handleMessage(state, msg(m), null, conn) };
    })();
    expect((await call({ type: 'asr_flush', id: 3 }))[0]).toEqual({ type: 'ok', id: 3 });
    expect((await call({ type: 'vad_mark', event: 'end' }))[0]).toBeNull();
    expect(made).toBe(0);
  });
});
