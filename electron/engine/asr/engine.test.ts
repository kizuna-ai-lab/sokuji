// @vitest-environment node
/**
 * The ASR engine (ported from sidecar/tests/test_asr_engine.py): mark-driven offline segmentation, init through the
 * resolver and the pool, and the streaming state machine (always-stream, per-utterance, the pre-roll, the backstops,
 * backpressure); then two sessions sharing one model. Python's tests poke the engine's private state; here the same
 * state is the engine's public fields, and a test's backend is loaded through init, as the model is.
 */
import '../test/env';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsrResult } from '../backends';
import type { Plan } from '../planner';
import { ModelPool } from '../pool';
import type { AsrStreamLike, TranscriptStyle } from './backend';
import { AsrEngine, AudioQueue, DEAD_STREAMS_MAX, RERUN_OFF_STRIKES, RING_SAMPLES, engineSeams, restoreEngineSeams, type AsrBackendLike, type AsrEvent } from './engine';

/** `n` int16 samples of `value`, as the client's bytes. */
const pcm = (n: number, value = 0) => new Uint8Array(new Int16Array(n).fill(value).buffer);
const plan = (backend: string, device: string, computeType: string): Plan => ({ backend, tier: device, device, computeType, artifact: 'tiny', rank: 1.0 } as unknown as Plan);
const collect = () => {
  const sent: AsrEvent[] = [];
  return { sent, send: async (m: AsrEvent) => { sent.push(m); } };
};
const results = (sent: AsrEvent[]) => sent.filter((m) => m.type === 'result');

afterEach(() => restoreEngineSeams());

class EchoBackend implements AsrBackendLike {
  readonly calls: Float32Array[] = [];
  async transcribe(samples: Float32Array) {
    this.calls.push(samples);
    return new AsrResult('seg-text');
  }
}

/** A new engine at 16 kHz holding `backend`, loaded through init on a CPU plan (no benchmark, no warm-up). */
const engineOn = async (backend: AsrBackendLike): Promise<AsrEngine> => {
  engineSeams.resolve = async () => [plan('native_asr', 'cpu', 'q8_0')];
  engineSeams.loadMeasured = async (plans) => [backend, plans[0], null, null];
  engineSeams.measureRtf = async () => null;
  const eng = new AsrEngine();
  await eng.init('m', '', 16000);
  return eng;
};

/** Points initStreaming at `backend`, loaded on `p` with `memoryBytes` measured. */
const stubStreaming = (backend: AsrBackendLike, p = plan('voxtral_realtime', 'vulkan', 'bfloat16'), memoryBytes: number | null = null) => {
  engineSeams.resolve = async () => [p];
  engineSeams.loadMeasured = async (plans) => [backend, plans[0], null, memoryBytes];
};

/** An offline engine at 16 kHz with an echo backend — no addon, no model. */
const offlineEngine = async (backend: AsrBackendLike = new EchoBackend()) => ({ eng: await engineOn(backend), backend: backend as EchoBackend });

describe('offline (mark-driven) segmentation', () => {
  it('buffers between the marks and transcribes on end, with the pre-roll', async () => {
    const { eng, backend } = await offlineEngine();
    expect(await eng.feed(pcm(1600))).toEqual([]);
    expect(await eng.mark('start')).toEqual([]);
    await eng.feed(pcm(1600, 1000));
    const out = await eng.mark('end');
    expect(out.map((m) => m.type)).toEqual(['result']);
    expect(out[0].text).toBe('seg-text');
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0].length).toBeGreaterThanOrEqual(1600);
  });

  it('the pre-roll ring seeds the segment and is capped', async () => {
    const { eng, backend } = await offlineEngine();
    for (let i = 0; i < 20; i++) await eng.feed(pcm(1600, 1));
    await eng.mark('start');
    await eng.mark('end');
    const [seg] = backend.calls;
    expect(seg.length).toBeGreaterThanOrEqual(RING_SAMPLES);
    expect(seg.length).toBeLessThanOrEqual(RING_SAMPLES + 1600);
  });

  it('cancel drops the segment', async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(1600, 1));
    expect(await eng.mark('cancel')).toEqual([]);
    expect(await eng.mark('end')).toEqual([]);
    expect(backend.calls).toEqual([]);
  });

  it('an end without a start does nothing', async () => {
    const { eng, backend } = await offlineEngine();
    expect(await eng.mark('end')).toEqual([]);
    expect(backend.calls).toEqual([]);
  });

  it('flush finalizes the open segment, once', async () => {
    const { eng } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(1600, 1));
    expect((await eng.flush()).map((m) => m.type)).toEqual(['result']);
    expect(await eng.flush()).toEqual([]);
  });

  it("the ring is cleared after an end: no tail duplicated into the next segment", async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(1600, 1));
    await eng.mark('end');
    await eng.mark('start');
    await eng.mark('end');
    expect(backend.calls).toHaveLength(1);
  });

  it('the 30 s backstop cuts a runaway segment', async () => {
    const { eng } = await offlineEngine();
    await eng.mark('start');
    const out: AsrEvent[] = [];
    for (let i = 0; i < 31; i++) out.push(...(await eng.feed(pcm(16000, 1))));
    expect(out.map((m) => m.type)).toEqual(['result']);
    expect((await eng.mark('end')).map((m) => m.type)).toEqual(['result']);
  });

  it('feeds while a transcription is running, and keeps each frame in its own segment', async () => {
    const seen: Float32Array[] = [];
    let release!: () => void;
    const { eng } = await offlineEngine({
      transcribe: async (samples) => {
        seen.push(samples);
        if (seen.length === 1) await new Promise<void>((r) => { release = r; });
        return new AsrResult(`seg${seen.length}`);
      },
    });
    await eng.mark('start');
    void eng.feed(pcm(1600, 100));
    const first = eng.mark('end');                           // its transcription is now running
    await new Promise((r) => setImmediate(r));
    await eng.feed(pcm(1600, 200));                          // accepted at once: into the ring
    await eng.mark('start');
    await eng.feed(pcm(1600, 300));
    const second = eng.mark('end');
    expect(seen).toHaveLength(1);                            // the second waits behind the first
    release();
    expect((await first)[0].text).toBe('seg1');
    expect((await second)[0].text).toBe('seg2');
    expect(Array.from(new Set(seen[0])).map((v) => Math.round(v * 32768))).toEqual([100]);
    expect(Array.from(new Set(seen[1])).map((v) => Math.round(v * 32768))).toEqual([200, 300]);
  });
});

/** A backend whose every call waits for the test to answer or fail it; records each call's window and signal. */
class GateBackend implements AsrBackendLike {
  readonly calls: Array<{ seconds: number; signal: AbortSignal | undefined }> = [];
  /** Each call's transcript style, in call order. */
  readonly styles: Array<TranscriptStyle | undefined> = [];
  private readonly gates: Array<{ resolve: (r: AsrResult) => void; reject: (e: unknown) => void }> = [];
  unloaded = false;
  transcribe(samples: Float32Array, _language: string | null, opts?: { signal?: AbortSignal; transcriptStyle?: TranscriptStyle }): Promise<AsrResult> {
    this.calls.push({ seconds: samples.length / 16000, signal: opts?.signal });
    this.styles.push(opts?.transcriptStyle);
    return new Promise((resolve, reject) => { this.gates.push({ resolve, reject }); });
  }
  answer(i: number, text: string): void {
    this.gates[i].resolve(new AsrResult(text));
  }
  fail(i: number, error: unknown): void {
    this.gates[i].reject(error);
  }
  async unload(): Promise<void> {
    this.unloaded = true;
  }
}

/** Lets queued work start (a job on the chain begins a microtask after it is queued). */
const tick = () => new Promise<void>((r) => setImmediate(r));

/** Feeds `s` seconds of 16 kHz audio in 0.1 s frames; resolves with every event those frames produced. */
const speak = (eng: AsrEngine, s: number): Promise<AsrEvent[]> => {
  const out: Array<Promise<AsrEvent[]>> = [];
  for (let i = 0; i < Math.round(s * 10); i++) out.push(eng.feed(pcm(1600, 1)));
  return Promise.all(out).then((x) => x.flat());
};

/** An engine loaded through init on a GateBackend, its clock manual (ms) and its log kept; 0.7 s of pre-roll fed. */
const liveEngine = async (partials?: boolean, style?: TranscriptStyle) => {
  const backend = new GateBackend();
  const clock = { ms: 0 };
  const logs: Array<[string, string]> = [];
  engineSeams.now = () => clock.ms;
  engineSeams.log = (level, message) => { logs.push([level, message]); };
  engineSeams.resolve = async () => [plan('native_asr', 'cpu', 'q8_0')];
  engineSeams.loadMeasured = async (plans) => [backend, plans[0], null, null];
  engineSeams.measureRtf = async () => null;
  const eng = new AsrEngine();
  if (style !== undefined) await eng.init('m', '', 16000, 'auto', null, partials ?? false, style);
  else if (partials === undefined) await eng.init('m', '', 16000);
  else await eng.init('m', '', 16000, 'auto', null, partials);
  await speak(eng, 1);                                       // the ring keeps the last 0.7 s
  return { eng, backend, clock, logs };
};
type Live = Awaited<ReturnType<typeof liveEngine>>;

/** Feeds `s` seconds, which must start re-run number `i`; it takes `ms` and answers `text`. Resolves with what was sent. */
const rerun = async (h: Live, s: number, i: number, text: string, ms = 100): Promise<AsrEvent[]> => {
  const sent = speak(h.eng, s);
  await tick();
  expect(h.backend.calls).toHaveLength(i + 1);
  h.clock.ms += ms;
  h.backend.answer(i, text);
  return sent;
};

/** Three runs that settle 'the cat' (confirmed): windows 1.2, 1.7 and 2.2 s. */
const settleTheCat = async (h: Live) => {
  await rerun(h, 0.5, 0, 'the cat');
  await rerun(h, 0.5, 1, 'the cat sat');
  return rerun(h, 0.5, 2, 'the cat sat on');
};

describe('transcript style (offline)', () => {
  it('every re-run and the final run with the style init was given', async () => {
    const { eng, backend } = await liveEngine(true, 'clean');
    expect(eng.transcriptStyle).toBe('clean');
    await eng.mark('start');
    void speak(eng, 0.5);
    await tick();
    expect(backend.calls).toHaveLength(1);
    expect(backend.calls[0].signal).toBeInstanceOf(AbortSignal);   // the style rides with the re-run's signal
    const end = eng.mark('end');
    await tick();
    backend.answer(0, 'hello');
    await tick();
    backend.answer(1, 'hello there');
    expect((await end).map((m) => m.text)).toEqual(['hello there']);
    expect(backend.styles).toEqual(['clean', 'clean']);
  });

  it('no style asks the model for its default, and a later init without one clears it', async () => {
    const { eng, backend } = await liveEngine(false, 'verbatim');
    await eng.init('m', '', 16000);                          // the same backend, loaded again
    expect(eng.transcriptStyle).toBeNull();
    await eng.mark('start');
    void speak(eng, 1);
    const end = eng.mark('end');
    await tick();
    backend.answer(0, 'hi');
    await end;
    expect(backend.styles).toEqual([undefined]);
  });
});

describe('live text: re-runs during speech (offline)', () => {
  it('starts no re-run when partials is off', async () => {
    const { eng, backend } = await liveEngine();
    await eng.mark('start');
    expect(await eng.mark('confirm')).toEqual([]);
    void speak(eng, 3);
    await tick();
    expect(backend.calls).toEqual([]);
    const end = eng.mark('end');
    await tick();
    backend.answer(0, 'hello');
    expect((await end).map((m) => m.text)).toEqual(['hello']);
    expect(backend.calls.map((c) => c.seconds)).toEqual([3.7]);
  });

  it('starts the first re-run once 0.5 s follows the start mark, over the pre-roll and segment', async () => {
    const { eng, backend } = await liveEngine(true);
    await eng.mark('start');
    void speak(eng, 0.4);
    await tick();
    expect(backend.calls).toEqual([]);
    void speak(eng, 0.1);
    await tick();
    expect(backend.calls.map((c) => c.seconds)).toEqual([(RING_SAMPLES + 8000) / 16000]);   // 0.7 s pre-roll + 0.5 s
  });

  it('never starts a re-run while one runs or a final is queued', async () => {
    const { eng, backend } = await liveEngine(true);
    await eng.mark('start');
    const first = speak(eng, 0.5);
    await tick();
    void speak(eng, 1);                                      // well past the next run's due point
    await tick();
    expect(backend.calls).toHaveLength(1);                   // one is running
    const end = eng.mark('end');                             // its final queues behind it
    await eng.mark('start');
    void speak(eng, 1);
    await tick();
    expect(backend.calls).toHaveLength(1);
    backend.answer(0, 'hello');
    expect(await first).toEqual([]);
    await tick();
    expect(backend.calls).toHaveLength(2);                   // the final, now running
    void speak(eng, 0.5);
    await tick();
    expect(backend.calls).toHaveLength(2);
    backend.answer(1, 'hello');
    expect((await end).map((m) => m.type)).toEqual(['result']);
    void speak(eng, 0.1);
    await tick();
    expect(backend.calls).toHaveLength(3);                   // the lane is free: the open utterance's first re-run
  });

  it('sends nothing before confirm, then the latest partial at once', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'hel')).toEqual([]);
    expect(await rerun(h, 0.5, 1, 'hello')).toEqual([]);
    expect(await h.eng.mark('confirm')).toEqual([{ type: 'partial', text: 'hello', stableLen: 0, durationMs: 1700, recognitionTimeMs: 100, seg: 1 }]);
    expect(await h.eng.mark('confirm')).toEqual([]);
  });

  it('a partial withheld until confirm counts its wait in recognitionTimeMs, so its audio is placed where it ended', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'hello', 100)).toEqual([]);   // withheld
    h.clock.ms += 400;
    expect(await h.eng.mark('confirm')).toEqual([{ type: 'partial', text: 'hello', stableLen: 0, durationMs: 1200, recognitionTimeMs: 500, seg: 1 }]);
  });

  it('an empty re-run before confirm drops the partial withheld before it', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'hello')).toEqual([]);     // withheld
    expect(await rerun(h, 0.5, 1, '')).toEqual([]);          // the model now hears nothing
    expect(await h.eng.mark('confirm')).toEqual([]);
  });

  it('a throwing re-run before confirm keeps the partial withheld before it', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'hello')).toEqual([]);     // withheld
    const running = speak(h.eng, 0.5);
    await tick();
    h.backend.fail(1, new Error('repetition detected (status -6)'));
    expect(await running).toEqual([]);
    expect(await h.eng.mark('confirm')).toMatchObject([{ type: 'partial', text: 'hello' }]);
  });

  it('a partial states settled text and its length', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await rerun(h, 0.5, 0, 'the cat');
    expect(await rerun(h, 0.5, 1, 'the cat sat')).toMatchObject([{ type: 'partial', text: 'the cat sat', stableLen: 0 }]);
    expect(await rerun(h, 0.5, 2, 'the cat sat on')).toEqual([{ type: 'partial', text: 'the cat sat on', stableLen: 7, durationMs: 2200, recognitionTimeMs: 100, seg: 1 }]);
  });

  it('an unchanged or empty partial sends nothing', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    expect(await rerun(h, 0.5, 0, '')).toEqual([]);
    expect(await rerun(h, 0.5, 1, 'hello')).toMatchObject([{ text: 'hello', stableLen: 0 }]);
    expect(await rerun(h, 0.5, 2, 'hello')).toEqual([]);
  });

  it('follows run time: Δ = clamp(4r, 0.5, 2)', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await rerun(h, 0.5, 0, 'a', 100);                        // r = 0.1 s → Δ = 0.5 s
    void speak(h.eng, 0.4);
    await tick();
    expect(h.backend.calls).toHaveLength(1);
    await rerun(h, 0.1, 1, 'a b', 300);                      // r = 0.3 s → Δ = 1.2 s
    void speak(h.eng, 1.1);
    await tick();
    expect(h.backend.calls).toHaveLength(2);
    await rerun(h, 0.1, 2, 'a b c', 450);                    // r = 0.45 s → Δ = 1.8 s
    void speak(h.eng, 1.7);
    await tick();
    expect(h.backend.calls).toHaveLength(3);
    void speak(h.eng, 0.1);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 1.7, 2.9, 4.7]);
  });

  it('stops re-running the utterance after a run over 0.5 s, and starts short again next utterance', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await rerun(h, 0.5, 0, 'one', 100);
    await rerun(h, 0.5, 1, 'one two', 600);
    void speak(h.eng, 3);
    await tick();
    expect(h.backend.calls).toHaveLength(2);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(2, 'one two three');
    expect((await end).map((m) => m.text)).toEqual(['one two three']);
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 1.7, 4.7, 1.2]);
  });

  it('a too-slow first re-run stops that utterance; the next utterance still re-runs', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await rerun(h, 0.5, 0, 'one', 600);
    void speak(h.eng, 2);
    await tick();
    expect(h.backend.calls).toHaveLength(1);                 // this utterance: no more re-runs
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, 'one');
    await end;
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 2);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 3.2, 1.2]);   // the next utterance: a re-run
  });

  it('a too-slow first re-run cut short by the end mark counts as a strike (the next utterance still re-runs)', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    h.clock.ms += 600;                                       // already over 0.5 s when the end mark comes
    const end = h.eng.mark('end');
    expect(h.backend.calls[0].signal?.aborted).toBe(true);
    h.backend.fail(0, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
    expect(await running).toEqual([]);
    await tick();
    h.backend.answer(1, 'hello');
    expect(await end).toMatchObject([{ type: 'result', text: 'hello' }]);
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 2);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 1.2, 1.2]);   // the next utterance: a re-run
  });

  /** One utterance whose first re-run is answered after `ms` (the helper ends it, answers its final and idles 1 s). */
  const utteranceWithFirstRerun = async (h: Live, ms: number) => {
    await h.eng.mark('start');
    const i = h.backend.calls.length;
    await rerun(h, 0.5, i, 'one', ms);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(i + 1, 'one');
    await end;
    await speak(h.eng, 1);
  };
  /** A slow first re-run that throws. */
  const utteranceWithThrowingSlowRerun = async (h: Live) => {
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const i = h.backend.calls.length;
    const running = speak(h.eng, 0.5);
    await tick();
    h.clock.ms += 600;
    h.backend.fail(i, new Error('repetition detected (status -6)'));
    await running;
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(i + 1, 'one');
    await end;
    await speak(h.eng, 1);
  };
  /** A slow first re-run cut short by the end mark. */
  const utteranceWithStaleSlowRerun = async (h: Live) => {
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const i = h.backend.calls.length;
    const running = speak(h.eng, 0.5);
    await tick();
    h.clock.ms += 600;
    const end = h.eng.mark('end');
    h.backend.fail(i, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
    await running;
    await tick();
    h.backend.answer(i + 1, 'one');
    await end;
    await speak(h.eng, 1);
  };
  /** Does the next utterance start a re-run? (It is cancelled afterwards.) */
  const startsRerun = async (h: Live): Promise<boolean> => {
    await h.eng.mark('start');
    const before = h.backend.calls.length;
    void speak(h.eng, 0.5);
    await tick();
    const started = h.backend.calls.length > before;
    await h.eng.mark('cancel');
    if (started) h.backend.fail(before, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
    await tick();
    return started;
  };

  it('two slow first re-runs in a row leave re-runs on', async () => {
    const h = await liveEngine(true);
    await utteranceWithFirstRerun(h, 600);
    await utteranceWithFirstRerun(h, 600);
    expect(await startsRerun(h)).toBe(true);
  });

  it('three slow first re-runs in a row turn re-runs off for the session', async () => {
    const h = await liveEngine(true);
    await utteranceWithFirstRerun(h, 600);
    await utteranceWithFirstRerun(h, 600);
    await utteranceWithFirstRerun(h, 600);
    expect(await startsRerun(h)).toBe(false);
    expect(await startsRerun(h)).toBe(false);
  });

  it('a fast first re-run resets the count: slow, slow, fast, slow, slow stays on', async () => {
    const h = await liveEngine(true);
    for (const ms of [600, 600, 100, 600, 600]) await utteranceWithFirstRerun(h, ms);
    expect(await startsRerun(h)).toBe(true);
  });

  it('an utterance that ends before any re-run finished leaves the count unchanged', async () => {
    const h = await liveEngine(true);
    await utteranceWithFirstRerun(h, 600);
    await utteranceWithFirstRerun(h, 600);
    await h.eng.mark('start');
    await speak(h.eng, 0.3);                                 // no re-run yet
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(h.backend.calls.length - 1, 'one');
    await end;
    await speak(h.eng, 1);
    expect(await startsRerun(h)).toBe(true);                 // still at two strikes
    await utteranceWithFirstRerun(h, 600);
    expect(await startsRerun(h)).toBe(false);
  });

  it('the throwing-slow and stale-slow first re-runs count as strikes', async () => {
    const h = await liveEngine(true);
    await utteranceWithThrowingSlowRerun(h);
    await utteranceWithStaleSlowRerun(h);
    expect(await startsRerun(h)).toBe(true);
    await utteranceWithFirstRerun(h, 600);
    expect(await startsRerun(h)).toBe(false);
  });

  it('a fast first re-run cut short by the end mark leaves re-runs on', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    h.clock.ms += 300;
    const end = h.eng.mark('end');
    h.backend.answer(0, 'hel');                              // finished after the abort: stale
    expect(await running).toEqual([]);
    await tick();
    h.backend.answer(1, 'hello');
    await end;
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 1.2, 1.2]);   // the next utterance re-runs
  });

  it('an end mark aborts the running re-run and the final follows it', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await settleTheCat(h);
    const running = speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls).toHaveLength(4);
    const end = h.eng.mark('end');
    expect(h.backend.calls[3].signal?.aborted).toBe(true);
    await tick();
    expect(h.backend.calls).toHaveLength(4);                 // the final waits for the aborted run to return
    h.backend.fail(3, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
    expect(await running).toEqual([]);
    await tick();
    expect(h.backend.calls).toHaveLength(5);
    expect(h.backend.calls[4].signal).toBeUndefined();
    h.backend.answer(4, 'The cat sat on the mat.');
    expect(await end).toMatchObject([{ type: 'result', text: 'the cat sat on the mat.', durationMs: 2700 }]);
    expect(h.logs.filter(([level]) => level === 'warn')).toEqual([]);   // an abort is not a failure
  });

  it('a stale re-run result is not sent', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    const end = h.eng.mark('end');
    h.backend.answer(0, 'hello');                            // it finished anyway
    expect(await running).toEqual([]);
    await tick();
    h.backend.answer(1, 'hello there');
    expect((await end).map((m) => [m.type, m.text])).toEqual([['result', 'hello there']]);
  });

  it('a throwing re-run sends nothing and the final still runs', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    h.backend.fail(0, new Error('repetition detected (status -6)'));
    expect(await running).toEqual([]);
    expect(h.logs).toContainEqual(['warn', '[engine] ASR re-run failed: repetition detected (status -6)']);
    expect(await rerun(h, 0.5, 1, 'hello')).toMatchObject([{ type: 'partial', text: 'hello' }]);   // the session goes on
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(2, 'hello world');
    expect((await end).map((m) => m.text)).toEqual(['hello world']);
  });

  it('a slow re-run that throws sends nothing and stops the utterance\'s re-runs; the next utterance starts short again', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await rerun(h, 0.5, 0, 'one', 100);
    const running = speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls).toHaveLength(2);
    h.clock.ms += 600;                                       // over 0.5 s, then it throws
    h.backend.fail(1, new Error('repetition detected (status -6)'));
    expect(await running).toEqual([]);
    void speak(h.eng, 3);
    await tick();
    expect(h.backend.calls).toHaveLength(2);                 // no more re-runs this utterance
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(2, 'one two three');
    const [result] = await end;
    expect(result).toMatchObject({ text: 'one two three', rerun: { runs: 1, failed: 1, stopped: true, off: false } });
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 1.7, 4.7, 1.2]);
  });

  it('a slow first re-run that throws stops the utterance; the next one still re-runs', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    h.clock.ms += 600;
    h.backend.fail(0, new Error('repetition detected (status -6)'));
    expect(await running).toEqual([]);
    void speak(h.eng, 2);
    await tick();
    expect(h.backend.calls).toHaveLength(1);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, 'one');
    const [result] = await end;
    expect(result.rerun).toEqual({ runs: 0, aborted: 0, failed: 1, p50Ms: null, maxMs: null, intervalMs: [500, 500], stopped: true, off: false });
    await speak(h.eng, 1);
    await h.eng.mark('start');
    void speak(h.eng, 2);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 3.2, 1.2]);   // the next utterance: a re-run
  });

  it('a cancelled segment sends nothing', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'thank you')).toEqual([]);   // withheld: the segment was never confirmed
    const running = speak(h.eng, 0.5);
    await tick();
    expect(await h.eng.mark('cancel')).toEqual([]);
    expect(h.backend.calls[1].signal?.aborted).toBe(true);
    h.backend.answer(1, 'thank you');
    expect(await running).toEqual([]);
    expect(await h.eng.mark('confirm')).toEqual([]);
    expect(await h.eng.mark('end')).toEqual([]);
    expect(h.backend.calls).toHaveLength(2);
  });

  it('an empty final hypothesis returns the settled text', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await settleTheCat(h);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(3, '');
    expect(await end).toMatchObject([{ type: 'result', text: 'the cat' }]);
  });

  it('an empty final after a sent partial sends an empty result', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    expect(await rerun(h, 0.5, 0, 'uh')).toMatchObject([{ type: 'partial', text: 'uh', stableLen: 0 }]);
    const end = h.eng.mark('end');
    await tick();
    h.clock.ms += 40;
    h.backend.answer(1, '');                                 // nothing settled: the final is the empty hypothesis
    // The client showed 'uh' and must take it back: it is told the utterance ended empty.
    expect(await end).toEqual([{
      type: 'result', text: '', startSample: 4800, durationMs: 1200, recognitionTimeMs: 40,
      rerun: { runs: 1, aborted: 0, failed: 0, p50Ms: 100, maxMs: 100, intervalMs: [500, 500], stopped: false, off: false },
    }]);
  });

  it('an empty final with no partial sent still sends nothing', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    expect(await rerun(h, 0.5, 0, 'uh')).toEqual([]);       // withheld: never confirmed, never sent
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, '');
    expect(await end).toEqual([]);
    await h.eng.mark('start');                               // confirmed, but too short for a re-run
    await h.eng.mark('confirm');
    void speak(h.eng, 0.3);
    const end2 = h.eng.mark('end');
    await tick();
    h.backend.answer(2, '');
    expect(await end2).toEqual([]);
  });

  it('the 30 s backstop keeps live text going for the same segment', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);                       // a re-run at 1.2 s, still running at the cap
    await tick();
    const cap = speak(h.eng, 28.8);                          // 0.7 + 0.5 + 28.8 = 30 s: the backstop cuts
    expect(h.backend.calls[0].signal?.aborted).toBe(true);
    h.backend.answer(0, 'one');
    expect(await running).toEqual([]);
    await tick();
    expect(h.backend.calls.map((c) => c.seconds)).toEqual([1.2, 30]);
    h.backend.answer(1, 'one two three');
    expect((await cap).map((m) => m.text)).toEqual(['one two three']);
    expect(await rerun(h, 0.5, 2, 'four')).toEqual([{ type: 'partial', text: 'four', stableLen: 0, durationMs: 500, recognitionTimeMs: 100, seg: 1 }]);
  });

  it('close during a running re-run sends nothing and still unloads', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    await h.eng.close();
    expect(h.backend.calls[0].signal?.aborted).toBe(true);
    expect(h.backend.unloaded).toBe(true);
    h.backend.answer(0, 'hello');
    expect(await running).toEqual([]);
  });

  it('a re-run that outlives a re-init is dropped', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    const running = speak(h.eng, 0.5);
    await tick();
    const next = new GateBackend();
    engineSeams.loadMeasured = async (plans) => [next, plans[0], null, null];
    await h.eng.init('m', '', 16000, 'auto', null, true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    h.backend.answer(0, 'old words');                        // returns into the new session's open segment
    expect(await running).toEqual([]);
    const sent = speak(h.eng, 0.5);
    await tick();
    next.answer(0, 'new words');
    expect(await sent).toMatchObject([{ type: 'partial', text: 'new words', seg: 1 }]);
  });

  it('seg counts start marks', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    expect(await rerun(h, 0.5, 0, 'one')).toMatchObject([{ text: 'one', seg: 1 }]);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, 'one');
    await end;
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    expect(await rerun(h, 0.5, 2, 'two')).toMatchObject([{ text: 'two', seg: 2 }]);
  });
});

describe('live text: re-run stats', () => {
  it('the result carries rerun stats when partials are on', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await rerun(h, 0.5, 0, 'the cat', 100);
    await rerun(h, 0.5, 1, 'the cat sat', 300);
    void speak(h.eng, 1.5);
    await tick();
    expect(h.backend.calls).toHaveLength(3);                 // the third re-run is running
    const end = h.eng.mark('end');                           // the end mark aborts it
    await tick();
    h.backend.fail(2, new Error('aborted'));
    await tick();
    h.backend.answer(3, 'the cat sat down');
    const [result] = await end;
    expect(result.rerun).toEqual({ runs: 2, aborted: 1, failed: 0, p50Ms: 100, maxMs: 300, intervalMs: [500, 1200], stopped: false, off: false });
  });

  it('counts a re-run that threw in failed, adding no time', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    const sent = speak(h.eng, 0.5);
    await tick();
    h.backend.fail(0, new Error('boom'));
    await sent;
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, 'hi');
    const [result] = await end;
    expect(result.rerun).toEqual({ runs: 0, aborted: 0, failed: 1, p50Ms: null, maxMs: null, intervalMs: [500, 500], stopped: false, off: false });
  });

  it('reports a stopped utterance (one strike: the session stays on)', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await rerun(h, 0.5, 0, 'slow', 800);
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(1, 'slow');
    const [result] = await end;
    expect(result.rerun).toEqual({ runs: 1, aborted: 0, failed: 0, p50Ms: 800, maxMs: 800, intervalMs: [500, 500], stopped: true, off: false });
  });

  it('gives a backstop result its utterance stats and the continuation fresh ones', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    const sent = speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls).toHaveLength(1);                 // a re-run is running
    const capped = speak(h.eng, 30);                         // the 30 s backstop cuts, aborting it; its final queues
    await tick();
    h.backend.fail(0, new Error('aborted'));
    await tick();
    h.backend.answer(1, 'a long text');
    await sent;
    const cap = (await capped).find((m) => m.type === 'result');
    expect(cap!.rerun).toEqual({ runs: 0, aborted: 1, failed: 0, p50Ms: null, maxMs: null, intervalMs: [500, 500], stopped: false, off: false });
    const end = h.eng.mark('end');                           // the continuation's own stats start fresh
    await tick();
    h.backend.answer(2, 'more');
    expect((await end)[0].rerun).toEqual({ runs: 0, aborted: 0, failed: 0, p50Ms: null, maxMs: null, intervalMs: [500, 500], stopped: false, off: false });
  });

  it('has no rerun field when partials are off', async () => {
    const { eng, backend } = await liveEngine();
    await eng.mark('start');
    void speak(eng, 1);
    const end = eng.mark('end');
    await tick();
    backend.answer(0, 'hello');
    const [result] = await end;
    expect('rerun' in result).toBe(false);
  });
});

describe('GPU warm-up', () => {
  const warmEngine = (device: string) => {
    const calls: number[] = [];
    const backend = { transcribe: async (s: Float32Array) => { calls.push(s.length / 16000); return new AsrResult(''); }, unload: async () => {} };
    const logs: Array<[string, string]> = [];
    engineSeams.log = (level, message) => { logs.push([level, message]); };
    engineSeams.resolve = async () => [plan('native_asr', device, 'q8_0')];
    engineSeams.loadMeasured = async (plans) => [backend, plans[0], null, null];
    engineSeams.measureRtf = async () => null;
    return { calls, logs, backend, eng: new AsrEngine() };
  };

  it('warms a GPU plan before init resolves', async () => {
    const { eng, calls, logs } = warmEngine('vulkan');
    await eng.init('m', '', 16000);
    expect(calls).toEqual([1, 2, 3, 5, 7, 10, 13, 19]);
    expect(typeof eng.resolved!.warmupMs).toBe('number');
    expect(logs.some(([l, m]) => l === 'info' && /^\[engine\] ASR warm-up: 8 runs in \d+ ms$/.test(m))).toBe(true);
  });

  it('does not warm a CPU plan', async () => {
    const { eng, calls } = warmEngine('cpu');
    await eng.init('m', '', 16000);
    expect(calls).toEqual([]);
    expect('warmupMs' in eng.resolved!).toBe(false);
  });

  it('warms Whisper once', async () => {
    const { eng, calls } = warmEngine('vulkan');
    await eng.init('whisper-large-v3-turbo', '', 16000);
    expect(calls).toEqual([1]);
  });

  it('a failed warm-up is logged and init still succeeds', async () => {
    const { eng, calls, logs, backend } = warmEngine('vulkan');
    backend.transcribe = async (s: Float32Array) => { calls.push(s.length / 16000); if (calls.length === 2) throw new Error('shader'); return new AsrResult(''); };
    await eng.init('m', '', 16000);
    expect(calls).toEqual([1, 2]);
    expect(logs.some(([l, m]) => l === 'warn' && m.includes('shader'))).toBe(true);
  });

  it('warms whether or not partials are on', async () => {
    const on = warmEngine('vulkan');
    await on.eng.init('m', '', 16000, 'auto', null, true);
    const off = warmEngine('vulkan');
    await off.eng.init('m', '', 16000, 'auto', null, false);
    expect(on.calls).toHaveLength(8);
    expect(off.calls).toHaveLength(8);
  });
});

describe.skipIf(!process.env.SOKUJI_RUN_ASR_MODEL || !process.env.SOKUJI_NATIVE_DIR)('a real engine', () => {
  it('transcribes the test clip', async () => {
    const { loadNative, useNative } = await import('../native');
    const { snapshotPath } = await import('../models/hfCache');
    const fs = await import('node:fs');
    process.env.HF_HOME = process.env.SOKUJI_REAL_HF_HOME ?? `${process.env.HOME}/.cache/huggingface`;
    useNative(loadNative(process.env.SOKUJI_NATIVE_DIR!), process.env.SOKUJI_NATIVE_DIR!);
    const dir = snapshotPath('csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17')!;
    const wav = fs.readFileSync(`${dir}/test_wavs/en.wav`);
    const bytes = new Uint8Array(wav.buffer, wav.byteOffset + 44, wav.byteLength - 44);
    const eng = new AsrEngine();
    await eng.init(null, '', 16000);
    await eng.mark('start');
    const texts: string[] = [];
    for (let i = 0; i < bytes.length; i += 8192) texts.push(...(await eng.feed(bytes.subarray(i, i + 8192))).map((m) => String(m.text)));
    texts.push(...(await eng.mark('end')).map((m) => String(m.text)));
    expect(texts.join(' ').toLowerCase()).toMatch(/gold|tribal/);
    await eng.close();
  });
});

describe('init', () => {
  const stubResolver = (load: () => [unknown, Plan, string | null, number | null], rtf: number | null = null) => {
    engineSeams.resolve = async () => [load()[1]];
    engineSeams.loadMeasured = async () => load();
    engineSeams.measureRtf = async () => rtf;
  };

  it('loads through the resolver and records the plan', async () => {
    const p = plan('ctranslate2', 'cpu', 'int8');
    const backend = { transcribe: async () => new AsrResult('resolved-text') };
    stubResolver(() => [backend, p, null, null]);
    const eng = new AsrEngine();
    expect(Number.isInteger(await eng.init('whisper-base', 'en', 24000, 'auto'))).toBe(true);
    expect(eng.resolved).toEqual({ backend: 'ctranslate2', device: 'cpu', computeType: 'int8' });
    expect((await eng.backend!.transcribe(new Float32Array(4), 'en')).text).toBe('resolved-text');
  });

  it('measures and keeps the rtf; leaves it out when the benchmark failed', async () => {
    const p = plan('ctranslate2', 'gpu-vulkan', 'float16');
    stubResolver(() => [{ transcribe: async () => new AsrResult('') }, { ...p, device: 'vulkan' }, null, null], 0.25);
    const eng = new AsrEngine();
    await eng.init('whisper-base', 'en');
    expect([eng.resolved!.device, eng.resolved!.rtf]).toEqual(['vulkan', 0.25]);
    engineSeams.measureRtf = async () => null;
    await eng.init('whisper-base');
    expect('rtf' in eng.resolved!).toBe(false);
  });

  it('frees the previous model on re-init and on close', async () => {
    const p = plan('ctranslate2', 'cpu', 'int8');
    const backends: Array<{ unloaded: boolean }> = [];
    engineSeams.resolve = async () => [p];
    engineSeams.loadMeasured = async () => {
      const b = { unloaded: false, transcribe: async () => new AsrResult('x'), unload: async () => { b.unloaded = true; } };
      backends.push(b);
      return [b, p, null, null];
    };
    engineSeams.measureRtf = async () => null;
    const eng = new AsrEngine();
    await eng.init('whisper-base');
    expect(backends.map((b) => b.unloaded)).toEqual([false]);
    await eng.init('whisper-base');
    expect(backends.map((b) => b.unloaded)).toEqual([true, false]);
    await eng.close();
    expect(backends.map((b) => b.unloaded)).toEqual([true, true]);
    expect(eng.backend).toBeNull();
  });

  it('keeps the measured memory and the fallback reason', async () => {
    stubResolver(() => [{ transcribe: async () => new AsrResult('') }, plan('ctranslate2', 'cpu', 'int8'), 'vulkan skipped; using CPU', 4_200_000_000]);
    const eng = new AsrEngine();
    await eng.init('sense-voice', 'en', 16000, 'auto');
    expect(eng.resolved!.memoryBytes).toBe(4_200_000_000);
    expect(String(eng.resolved!.fallbackReason)).toContain('using CPU');
  });

  it('streaming init records the device and memory', async () => {
    const eng = new AsrEngine();
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => quietStream(), unload: () => {} }, undefined, 8_000_000_000);
    await eng.initStreaming('voxtral-mini-4b-realtime', 'en', 24000, 'auto');
    expect([eng.resolved!.device, eng.resolved!.memoryBytes]).toEqual(['vulkan', 8_000_000_000]);
  });

  it('the streaming pre-check hands the pin to the resolver', async () => {
    const seen: Array<[string, string | null]> = [];
    engineSeams.resolve = async (id, _o, pin) => { seen.push([id, pin]); return [plan('native_asr_stream', 'cpu', 'q8_0')]; };
    const eng = new AsrEngine();
    expect(await eng.resolvesToStreaming('voxtral-mini-4b-realtime', 'auto', 'q8_0')).toBe(true);
    expect(await eng.resolvesToStreaming('voxtral-mini-4b-realtime', 'auto')).toBe(true);
    expect(seen).toEqual([['voxtral-mini-4b-realtime', 'q8_0'], ['voxtral-mini-4b-realtime', null]]);
    engineSeams.resolve = async () => [plan('native_asr', 'cpu', 'q8_0')];
    expect(await eng.resolvesToStreaming('sense-voice', 'auto')).toBe(false);
    engineSeams.resolve = async () => { throw new Error('no plan'); };
    expect(await eng.resolvesToStreaming('x', 'auto')).toBe(false);
  });
});

/** A scripted stream: drain answers queued deltas once, end the joined text. */
class FakeStream implements AsrStreamLike {
  fed = 0;
  pendingDeltas = ['he', 'llo '];
  ended = false;
  abortedCalled = false;
  feed(samples: Float32Array) { this.fed += samples.length; }
  drain() { const out = this.pendingDeltas; this.pendingDeltas = []; return out; }
  end() { this.ended = true; return 'hello world'; }
  abort() { this.abortedCalled = true; }
}

/** A stream with the given end() and nothing to drain. */
const quietStream = (end: () => string = () => '') => ({ feed() {}, drain: () => [] as string[], end, abort() {} });

/**
 * An engine already in a streaming mode at 16 kHz, its backend opening `make()` and counting opens. It is loaded
 * through initStreaming; the stream that opens is set aside, so a test starts with none and counts only its own opens.
 */
async function streamingEngine(mode: 'always_stream' | 'per_utterance', make: () => AsrStreamLike, opts: Partial<AsrEngine> = {}) {
  const opened = { n: 0 };
  let initDone = false;
  stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => (initDone ? (opened.n++, make()) : quietStream()) });
  const eng = new AsrEngine();
  await eng.initStreaming('m', '', 16000);
  initDone = true;
  eng.stream = null;
  eng.mode = mode;
  Object.assign(eng, opts);
  return { eng, opened };
}

describe('streaming', () => {
  it('close aborts an open stream and stops the loop', async () => {
    const eng = await engineOn({ transcribe: async () => new AsrResult(''), unload: () => {} });
    let aborted = false;
    eng.stream = { ...quietStream(), abort: () => { aborted = true; } };
    eng.audioQ = new AudioQueue();
    await eng.close();
    expect(aborted).toBe(true);
    expect(eng.stream).toBeNull();
    expect(eng.audioQ.getNowait()).toBeNull();                   // the loop's stop sentinel
  });

  it('feedStream enqueues and answers nothing to send', () => {
    const eng = new AsrEngine();
    eng.audioQ = new AudioQueue();
    expect(eng.feedStream(new Uint8Array([0, 0, 1, 0]))).toEqual([]);
    expect(eng.audioQ.size()).toBe(1);
  });

  it('per utterance: partials, then one result at the end', async () => {
    const fs = new FakeStream();
    const eng = new AsrEngine();
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => fs, unload: () => {} });
    await eng.initStreaming('voxtral-mini-4b-realtime', 'en', 24000, 'vulkan');
    eng.mode = 'per_utterance';
    await eng.mark('start');
    eng.feedStream(pcm(16000));
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    const types = sent.map((m) => m.type);
    expect(types).toContain('partial');
    expect(types.at(-1)).toBe('result');
    expect(sent.at(-1)!.text).toBe('hello world');
    expect(fs.ended).toBe(true);
    expect(types).not.toContain('speech_start');
  });

  it('per utterance: cancel aborts without a result', async () => {
    const fs = new FakeStream();
    const eng = new AsrEngine();
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => fs, unload: () => {} });
    await eng.initStreaming('voxtral-mini-4b-realtime', 'en', 24000, 'vulkan');
    eng.mode = 'per_utterance';
    await eng.mark('start');
    eng.feedStream(pcm(1600));
    await eng.mark('cancel');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(results(sent)).toEqual([]);
    expect(fs.abortedCalled).toBe(true);
    expect(eng.stream).toBeNull();
  });

  it('always-stream: cancel does not cut', async () => {
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(() => 'should not be called'), { pending: 'some words', inSpeech: true, speechSamples: 8000 });
    eng.stream = quietStream(() => 'should not be called');
    eng.feedStream(pcm(1600));
    await eng.mark('cancel');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(results(sent)).toEqual([]);
    expect(opened.n).toBe(0);
    expect([eng.inSpeech, eng.speechSamples]).toEqual([false, 0]);
  });

  it('always-stream: an end cuts with the complete held tail, and reopens', async () => {
    const tail = () => 'country can do for you. do for your country.';
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(tail), { pending: 'country can do for you.', inSpeech: true, speechSamples: 8000 });
    eng.stream = quietStream(tail);
    eng.feedStream(pcm(1600));
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(String(results(sent).at(-1)!.text)).toContain('do for your country.');
    expect(opened.n).toBe(1);
    expect(eng.pending).toBe('');
  });

  it('always-stream: an end on a stream that heard no speech does not cut', async () => {
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(), { pending: '', inSpeech: false, speechSamples: 0 });
    eng.stream = quietStream();
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(results(sent)).toEqual([]);
    expect(opened.n).toBe(0);
  });

  it('always-stream: an end flushes text the model still held, with nothing pending', async () => {
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(() => 'ok'), { pending: '', inSpeech: true, speechSamples: 8000 });
    eng.stream = quietStream(() => 'ok');
    eng.feedStream(pcm(1600));
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(results(sent).at(-1)!.text).toBe('ok');
    expect(opened.n).toBe(1);
  });

  it('always-stream: the 20 s run-on cap forces a cut', async () => {
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(() => 'a very long run on utterance'), { pending: 'a very long run on', inSpeech: true, speechSamples: 20 * 16000 });
    eng.stream = quietStream(() => 'a very long run on utterance');
    const { sent, send } = collect();
    await eng.driveAlways(send, pcm(1600));
    expect(opened.n).toBe(1);
    expect(results(sent).length).toBeGreaterThan(0);
  });

  it('every stream (re)open forwards the source language', async () => {
    const seen: Array<string | null> = [];
    const eng = await engineOn({ transcribe: async () => new AsrResult(''), openStream: (language) => { seen.push(language); return quietStream(); } });
    eng.language = 'ja';
    eng.openStream();
    eng.language = null;
    eng.openStream();
    expect(seen).toEqual(['ja', null]);
  });

  it('every stream (re)open forwards the transcript style, and only when one was asked for', async () => {
    const seen: unknown[][] = [];
    const eng = await engineOn({ transcribe: async () => new AsrResult(''), openStream: (...args: unknown[]) => { seen.push(args); return quietStream(); } });
    eng.language = 'ja';
    eng.transcriptStyle = 'clean';
    eng.openStream();
    eng.transcriptStyle = null;
    eng.openStream();
    expect(seen).toEqual([['ja', { transcriptStyle: 'clean' }], ['ja']]);
  });

  it('initStreaming keeps the style for the stream it opens', async () => {
    const eng = new AsrEngine();
    const seen: unknown[][] = [];
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: (...args: unknown[]) => { seen.push(args); return quietStream(); }, unload: () => {} });
    await eng.initStreaming('voxtral-mini-4b-realtime', 'en', 24000, 'vulkan', null, 'clean');
    expect(seen).toEqual([['en', { transcriptStyle: 'clean' }]]);
    await eng.close();
  });

  it('initStreaming answers only once its stream holds its session, waiting for it in the model lane', async () => {
    let answer!: () => void;
    const fedA: number[] = [];
    const first: AsrStreamLike = { ...quietStream(), feed: (s: Float32Array) => { fedA.push(s.length); } };
    const second: AsrStreamLike = { ...quietStream(), opened: () => new Promise<void>((r) => { answer = r; }) };
    const streams = [first, second];
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => streams.shift()!, unload: () => {} });
    const pool = new ModelPool<AsrBackendLike>('asr');
    const a = new AsrEngine(pool);
    const b = new AsrEngine(pool);
    await a.initStreaming('voxtral-mini-4b-realtime', 'en', 16000);
    let ready = false;
    const init = b.initStreaming('voxtral-mini-4b-realtime', 'ja', 16000).then(() => { ready = true; });
    await vi.waitFor(() => expect(streams).toEqual([]));         // b's stream is opening
    const feeding = a.driveAlways(collect().send, pcm(1600));     // a's next frame waits for its turn on the model
    await new Promise((r) => setTimeout(r, 10));
    expect([ready, fedA]).toEqual([false, []]);                  // no ready, and the lane is b's until its open is answered
    answer();
    await Promise.all([init, feeding]);
    expect([ready, fedA, b.stream]).toEqual([true, [1600], second]);
    await Promise.all([a.close(), b.close()]);
  });

  it('a streaming init whose stream cannot take a session fails with the cause, and lets go of the model', async () => {
    let aborted = false;
    let unloads = 0;
    const stream: AsrStreamLike = {
      ...quietStream(),
      abort: () => { aborted = true; },
      opened: async () => { throw new Error('sk_asr_stream_open: session: out of memory (status -6)'); },
    };
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => stream, unload: () => { unloads++; } });
    const eng = new AsrEngine();
    await expect(eng.initStreaming('voxtral-mini-4b-realtime', 'en', 16000, 'vulkan'))
      .rejects.toThrow(/recognition stream.*voxtral-mini-4b-realtime.*out of memory/);
    expect([aborted, eng.backend, eng.stream, unloads]).toEqual([true, null, null, 1]);
  });

  it('always-stream: a stream that died salvages its pending text and reopens', async () => {
    const dead = () => ({ ...quietStream(), aborted: true });
    const { eng, opened } = await streamingEngine('always_stream', dead, { pending: 'partial words', inSpeech: true, speechSamples: 0 });
    eng.stream = dead();
    const { sent, send } = collect();
    await eng.driveAlways(send, pcm(1600));
    expect(results(sent).at(-1)!.text).toBe('partial words');
    expect(opened.n).toBe(1);
    expect([eng.pending, eng.speechSamples]).toEqual(['', 0]);
  });

  it('always-stream: an end whose flush fails still reopens', async () => {
    const failing = () => quietStream(() => { throw new Error('generate crashed during flush'); });
    const { eng, opened } = await streamingEngine('always_stream', failing, { pending: 'some words', inSpeech: true, speechSamples: 8000 });
    eng.stream = failing();
    eng.feedStream(pcm(1600));
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(opened.n).toBe(1);
    expect(results(sent)).toEqual([]);
    expect(eng.pending).toBe('');
    // The client is told why the utterance has no text (a hung finalize is cut by its deadline with this kind of error).
    expect(sent.filter((m) => m.type === 'error').map((m) => m.message)).toEqual(['generate crashed during flush']);
  });

  it('backpressure degrades to per-utterance and keeps the utterance going', async () => {
    const { eng } = await streamingEngine('always_stream', () => quietStream(), { pending: 'held text', inSpeech: true, speechSamples: 0 });
    eng.stream = quietStream();
    const buf = pcm(16000);                                      // 1 s per buffer
    for (let i = 0; i < 4; i++) eng.audioQ!.put(buf);           // > 3 s backed up
    const { sent, send } = collect();
    await eng.driveAlways(send, buf);
    expect(eng.mode).toBe('per_utterance');
    expect(sent.some((m) => m.type === 'result' && m.text === 'held text')).toBe(true);
    expect(eng.stream).not.toBeNull();                           // the gated continuation
  });

  it('a degrade resets the per-utterance backstop counter', async () => {
    const { eng } = await streamingEngine('always_stream', () => quietStream(() => 'should not fire'), { pending: '', inSpeech: true, speechSamples: 0, uttFed: 19 * 16000 });
    eng.stream = quietStream(() => 'should not fire');
    const buf = pcm(16000);
    for (let i = 0; i < 4; i++) eng.audioQ!.put(buf);
    const { sent, send } = collect();
    await eng.driveAlways(send, buf);
    expect([eng.mode, eng.uttFed]).toEqual(['per_utterance', 0]);
    expect(eng.stream).not.toBeNull();
    while (!eng.audioQ!.empty()) eng.audioQ!.getNowait();
    eng.audioQ!.put(buf);
    await eng.driveOnce(send);
    expect(results(sent)).toEqual([]);
  });

  it('silence never degrades always-stream', async () => {
    const { eng } = await streamingEngine('always_stream', () => quietStream(), { pending: '', inSpeech: false, speechSamples: 0 });
    eng.stream = quietStream();
    const { send } = collect();
    for (let i = 0; i < 8; i++) await eng.driveAlways(send, pcm(16000));
    expect(eng.mode).toBe('always_stream');
    expect(eng.stream).not.toBeNull();
  });

  const recording = (feeds: Float32Array[], end = 'x') => () => ({ feed: (s: Float32Array) => { feeds.push(s); }, drain: () => [] as string[], end: () => end, abort() {} });

  it('per utterance: a start replays the pre-roll first', async () => {
    const feeds: Float32Array[] = [];
    const { eng } = await streamingEngine('per_utterance', recording(feeds), { inSpeech: false });
    eng.feedStream(pcm(8000, 1000));
    eng.feedStream(pcm(8000, 2000));
    await eng.mark('start');
    eng.feedStream(pcm(8000, 3000));
    eng.feedStream(pcm(8000, 4000));
    await eng.driveOnce(collect().send);
    expect(feeds).toHaveLength(3);
    expect(feeds[0].length).toBe(16000);
    expect(feeds[0][0]).toBeGreaterThan(0.02);
    expect(feeds[0][15999]).toBeGreaterThan(0.05);
    expect(Math.abs(feeds[1][0] - 3000 / 32768)).toBeLessThan(1e-4);
    expect(Math.abs(feeds[2][0] - 4000 / 32768)).toBeLessThan(1e-4);
  });

  it('the pre-roll is capped', async () => {
    const feeds: Float32Array[] = [];
    const { eng } = await streamingEngine('per_utterance', recording(feeds), { inSpeech: false });
    for (let i = 0; i < 10; i++) eng.feedStream(pcm(8000));
    await eng.mark('start');
    await eng.driveOnce(collect().send);
    expect(feeds[0].length).toBeGreaterThanOrEqual(11200);
    expect(feeds[0].length).toBeLessThan(11200 + 8000);
  });

  it('the pre-roll is cleared after a finalize', async () => {
    const { eng } = await streamingEngine('per_utterance', recording([], 'first'), { inSpeech: false });
    eng.feedStream(pcm(8000, 1000));
    await eng.mark('start');
    eng.feedStream(pcm(8000, 2000));
    await eng.mark('end');
    await eng.driveOnce(collect().send);
    expect(eng.preroll).toEqual([]);
  });

  it('a faster-than-realtime utterance returns to always-stream', async () => {
    const { eng } = await streamingEngine('per_utterance', () => quietStream(() => 'quick'), { inSpeech: false });
    await eng.mark('start');
    eng.feedStream(pcm(16000));
    eng.feedStream(pcm(16000));
    await eng.mark('end');
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(sent.some((m) => m.type === 'result' && m.text === 'quick')).toBe(true);
    expect(eng.mode).toBe('always_stream');
    expect(eng.stream).not.toBeNull();
  });

  it('the 20 s per-utterance backstop cuts and reopens in place', async () => {
    const { eng } = await streamingEngine('per_utterance', () => quietStream(() => 'backstop cut'), { inSpeech: false });
    await eng.mark('start');
    for (let i = 0; i < 21; i++) eng.feedStream(pcm(16000));
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(results(sent).map((m) => m.text)).toEqual(['backstop cut']);
    expect(eng.stream).not.toBeNull();
    expect(eng.uttFed).toBe(16000);
    expect(eng.uttStartSample).toBe(19 * 16000);
  });

  it('cuts at the marks between the frames they arrived between', async () => {
    const streams: Float32Array[][] = [];
    const make = () => {
      const feeds: Float32Array[] = [];
      streams.push(feeds);
      return { feed: (s: Float32Array) => { feeds.push(s); }, drain: () => [] as string[], end: () => 'u', abort() {} };
    };
    const { eng } = await streamingEngine('per_utterance', make, { inSpeech: false });
    const loop = eng.runStream(collect().send);
    eng.feedStream(pcm(1600, 10));                              // before: the pre-roll
    await eng.mark('start');
    eng.feedStream(pcm(1600, 20));
    eng.feedStream(pcm(1600, 30));
    await eng.mark('end');
    eng.feedStream(pcm(1600, 40));                              // after: the next stream's, not this utterance's
    eng.feedStream(null);                                       // the end of the input
    await loop;
    const values = streams.map((feeds) => feeds.map((f) => Array.from(new Set(f)).map((v) => Math.round(v * 32768))));
    expect(values[0]).toEqual([[10], [20], [30]]);
    expect(values[1]).toEqual([[40]]);                          // the fast utterance reopened always-stream
  });

  it('a stream the library refused is replaced, and the session goes on', async () => {
    let n = 0;
    const make = (): AsrStreamLike => {
      n++;
      const dead = n === 1;
      return { get aborted() { return dead; }, feed() {}, drain: () => [], end: () => '', abort() {} };
    };
    const { eng, opened } = await streamingEngine('always_stream', make, { inSpeech: true });
    eng.stream = make();
    opened.n = 0;
    const { send } = collect();
    await eng.driveAlways(send, pcm(1600));
    expect(opened.n).toBe(1);
    expect(eng.stream.aborted).toBe(false);
  });

  const OOM = 'sk_asr_stream_open: session: out of memory (status -6)';
  /** A stream that died on its first frame having said nothing: an open that got no session. */
  const deadOnArrival = (): AsrStreamLike => ({ ...quietStream(), aborted: true, error: new Error(OOM) } as AsrStreamLike);
  const errorsIn = (sent: AsrEvent[]) => sent.filter((m) => m.type === 'error');

  it(`always-stream: ${DEAD_STREAMS_MAX} streams in a row that die saying nothing are given up: said once, none opened until the next start mark`, async () => {
    const { eng, opened } = await streamingEngine('always_stream', deadOnArrival, { inSpeech: false });
    eng.stream = deadOnArrival();
    const { sent, send } = collect();
    await eng.driveAlways(send, pcm(1600));                      // one death is salvaged and reopened, as always
    expect([opened.n, errorsIn(sent)]).toEqual([1, []]);
    await eng.driveAlways(send, pcm(1600));                      // the reopened one dies too
    expect([opened.n, eng.stream]).toEqual([1, null]);
    for (let i = 0; i < 3; i++) await eng.driveAlways(send, pcm(1600));
    expect(opened.n).toBe(1);                                    // no allocation retried frame after frame
    expect(errorsIn(sent)).toEqual([{ type: 'error', message: expect.stringMatching(/out of memory/) }]);
    expect(results(sent)).toEqual([]);
    await eng.dispatch(send, { mark: 'start' });                 // the next speech start opens one again
    expect(opened.n).toBe(2);
    expect(eng.inSpeech).toBe(true);
    expect([eng.stream, errorsIn(sent).length]).toEqual([null, 1]);   // it died too: given up again, not said twice
    await eng.dispatch(send, { mark: 'start' });
    expect(opened.n).toBe(3);
  });

  it('always-stream: a stream that said something before it died starts the count again', async () => {
    let fed = false;
    const sayingThenDead = (): AsrStreamLike => ({
      ...quietStream(), feed() { fed = true; }, drain: () => (fed ? ['word '] : []), get aborted() { return fed; },
    });
    const next = [sayingThenDead, deadOnArrival, deadOnArrival];
    const { eng, opened } = await streamingEngine('always_stream', () => next.shift()!(), { inSpeech: true });
    eng.stream = deadOnArrival();
    const { sent, send } = collect();
    await eng.driveAlways(send, pcm(1600));                      // dies saying nothing: 1
    await eng.driveAlways(send, pcm(1600));                      // says "word", then dies: salvaged, the count starts again
    await eng.driveAlways(send, pcm(1600));                      // dies saying nothing: 1
    expect([opened.n, errorsIn(sent), results(sent).map((m) => m.text)]).toEqual([3, [], ['word']]);
    await eng.driveAlways(send, pcm(1600));                      // dies saying nothing: 2, given up
    expect([opened.n, eng.stream, errorsIn(sent).length]).toEqual([3, null, 1]);
  });

  it('always-stream: the stream opened at a start mark after giving up hears the onset it missed', async () => {
    const feeds: number[] = [];
    let healthy = false;
    const make = (): AsrStreamLike => (healthy ? { ...quietStream(), feed: (s: Float32Array) => { feeds.push(s.length); } } : deadOnArrival());
    const { eng, opened } = await streamingEngine('always_stream', make, { inSpeech: false });
    eng.stream = deadOnArrival();
    const { send } = collect();
    for (let i = 0; i < 4; i++) await eng.driveAlways(send, pcm(1600));
    expect([opened.n, eng.stream]).toEqual([1, null]);
    healthy = true;                                              // the memory is back
    await eng.dispatch(send, { mark: 'start' });
    expect(opened.n).toBe(2);
    expect(feeds).toEqual([4 * 1600]);                           // the pre-roll, replayed
    await eng.driveAlways(send, pcm(1600));
    expect(feeds).toEqual([4 * 1600, 1600]);
  });

  it('always-stream: an end right after that start finalizes what the replayed onset said', async () => {
    let healthy = false;
    const make = (): AsrStreamLike => (healthy ? quietStream(() => 'hello') : deadOnArrival());
    const { eng, opened } = await streamingEngine('always_stream', make, { inSpeech: false });
    eng.stream = deadOnArrival();
    const { sent, send } = collect();
    for (let i = 0; i < 4; i++) await eng.driveAlways(send, pcm(1600));
    healthy = true;
    await eng.dispatch(send, { mark: 'start' });                 // the onset is replayed; no frame follows
    await eng.dispatch(send, { mark: 'end' });
    expect(results(sent).map((m) => m.text)).toEqual(['hello']);
    expect(opened.n).toBe(3);                                    // ended and reopened
  });

  it('always-stream: a start and end with nothing heard between them finalize nothing', async () => {
    const { eng, opened } = await streamingEngine('always_stream', () => quietStream(() => 'ghost'), { inSpeech: false });
    eng.stream = quietStream(() => 'ghost') as AsrStreamLike;
    const { sent, send } = collect();
    await eng.dispatch(send, { mark: 'start' });
    await eng.dispatch(send, { mark: 'end' });
    expect([results(sent), opened.n]).toEqual([[], 0]);
  });
});

describe('close() racing a newer session', () => {
  it('a close still unloading the old model does not clear what the new session has received', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const eng = await engineOn({ transcribe: async () => new AsrResult('x'), unload: async () => { await gate; } });
    const closing = eng.close();                       // the old session's close, stuck unloading its model
    const fresh = new EchoBackend();
    engineSeams.loadMeasured = async (plans) => [fresh, plans[0], null, null];
    await eng.init('m', '', 16000);                    // a newer init has taken over and loaded its own model
    await eng.feed(pcm(1600, 1));                      // and its client is already sending audio
    release();
    await closing;
    expect(eng.backend).toBe(fresh);
    expect(eng.ringLen).toBe(1600);
  });
});

describe('a cap cut back at a pause (end with back)', () => {
  /** A call's samples as the client's int16 values. */
  const values = (a: Float32Array) => Array.from(a, (v) => Math.round(v * 32768));
  const run = (n: number, v: number) => new Array<number>(n).fill(v);

  it('splits the segment: the head is transcribed, the next start opens with the tail', async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(16000, 1000));
    await eng.feed(pcm(8000, 2000));
    await eng.mark('end', 8000);
    await eng.mark('start');
    await eng.feed(pcm(1600, 3000));
    await eng.mark('end');
    expect(backend.calls).toHaveLength(2);
    expect(values(backend.calls[0])).toEqual(run(16000, 1000));
    expect(values(backend.calls[1])).toEqual([...run(8000, 2000), ...run(1600, 3000)]);
  });

  it("the head's startSample is unchanged, its durationMs is the head's, its recognitionTimeMs adds back", async () => {
    const { eng } = await offlineEngine();
    engineSeams.now = () => 1000;                            // transcription takes no time
    await eng.mark('start');
    await eng.feed(pcm(24000, 1));
    const head = await eng.mark('end', 8000);
    expect(head).toMatchObject([{ type: 'result', startSample: 0, durationMs: 1000, recognitionTimeMs: 500 }]);
    await eng.mark('start');
    await eng.feed(pcm(1600, 1));
    const next = await eng.mark('end');
    expect(next).toMatchObject([{ type: 'result', startSample: 16000, durationMs: 600, recognitionTimeMs: 0 }]);
  });

  it('back at or past the segment length cuts as today', async () => {
    for (const back of [24000, 24001]) {
      const { eng, backend } = await offlineEngine();
      await eng.mark('start');
      await eng.feed(pcm(24000, 1));
      expect(await eng.mark('end', back)).toMatchObject([{ durationMs: 1500, recognitionTimeMs: expect.any(Number) }]);
      await eng.mark('start');
      await eng.mark('end');
      expect(backend.calls.map((c) => c.length)).toEqual([24000]);   // no tail opened the next segment
    }
  });

  it('back 0, negative, fractional or missing cuts as today', async () => {
    for (const back of [0, -8000, 8000.5, undefined]) {
      const { eng, backend } = await offlineEngine();
      await eng.mark('start');
      await eng.feed(pcm(24000, 1));
      await eng.mark('end', back);
      await eng.mark('start');
      await eng.mark('end');
      expect(backend.calls.map((c) => c.length)).toEqual([24000]);
    }
  });

  it('two caps in a row: every sample in exactly one segment', async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(16000, 1));
    await eng.mark('end', 4000);
    await eng.mark('start');
    await eng.feed(pcm(16000, 2));
    await eng.mark('end', 6000);
    await eng.mark('start');
    await eng.feed(pcm(1600, 3));
    await eng.mark('end');
    expect(backend.calls.map((c) => c.length)).toEqual([12000, 14000, 7600]);
    expect(backend.calls.flatMap((c) => values(c))).toEqual([...run(16000, 1), ...run(16000, 2), ...run(1600, 3)]);
  });

  it('a turn that ends right after a split transcribes the tail alone', async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(16000, 1));
    await eng.feed(pcm(8000, 2));
    await eng.mark('end', 8000);
    await eng.mark('start');
    await eng.mark('end');
    expect(backend.calls).toHaveLength(2);
    expect(values(backend.calls[1])).toEqual(run(8000, 2));
  });

  it('a cancel right after a split drops the tail', async () => {
    const { eng, backend } = await offlineEngine();
    await eng.mark('start');
    await eng.feed(pcm(24000, 1));
    await eng.mark('end', 8000);
    await eng.mark('start');
    await eng.mark('cancel');
    await eng.mark('start');
    await eng.mark('end');
    expect(backend.calls.map((c) => c.length)).toEqual([16000]);
  });

  it('a streaming engine ignores back', async () => {
    const fs = new FakeStream();
    const eng = new AsrEngine();
    stubStreaming({ STREAMING: true, transcribe: async () => new AsrResult(''), openStream: () => fs, unload: () => {} });
    await eng.initStreaming('voxtral-mini-4b-realtime', 'en', 24000, 'vulkan');
    eng.mode = 'per_utterance';
    await eng.mark('start');
    eng.feedStream(pcm(16000));
    await eng.mark('end', 8000);
    const { sent, send } = collect();
    await eng.driveOnce(send);
    expect(sent.at(-1)).toMatchObject({ type: 'result', text: 'hello world' });
    expect(fs.ended).toBe(true);
  });

  it('with live text, a split is allowed when the settled text was heard before the cut', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await settleTheCat(h);                                   // open segment 2.2 s, settled text heard in 1.2 s
    const end = h.eng.mark('end', 8000);
    await tick();
    expect(h.backend.calls).toHaveLength(4);
    expect(h.backend.calls[3].seconds).toBe(1.7);
    h.backend.answer(3, 'The cat sat.');
    const [result] = await end;
    expect(String(result.text).startsWith('the cat')).toBe(true);
  });

  it("with live text, a split is refused when settled text passes the cut, and the end is today's", async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await settleTheCat(h);
    const end = h.eng.mark('end', 20000);                    // the cut at 0.95 s: before the settled 1.2 s
    await tick();
    expect(h.backend.calls[3].seconds).toBe(2.2);
    h.backend.answer(3, 'The cat sat on.');
    await end;
    await h.eng.mark('start');
    void speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls[4].seconds).toBe(0.5);           // fresh audio only: no tail, no pre-roll
  });

  it('the bound is inclusive', async () => {
    for (const [back, seconds] of [[16000, 1.2], [16001, 2.2]] as const) {
      const h = await liveEngine(true);
      await h.eng.mark('start');
      await h.eng.mark('confirm');
      await settleTheCat(h);
      const end = h.eng.mark('end', back);
      await tick();
      expect(h.backend.calls[3].seconds).toBe(seconds);
      h.backend.answer(3, 'The cat.');
      await end;
    }
  });

  /** Does a fresh utterance start a re-run? (It is cancelled afterwards.) */
  const startsRerun = async (h: Live): Promise<boolean> => {
    await h.eng.mark('start');
    const before = h.backend.calls.length;
    void speak(h.eng, 0.5);
    await tick();
    const started = h.backend.calls.length > before;
    await h.eng.mark('cancel');
    if (started) h.backend.fail(before, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
    await tick();
    return started;
  };

  it('a continuation that opens with the tail does not count its slow first re-run as a strike', async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await rerun(h, 0.5, 0, 'one', 100);                      // a fast first re-run: no strikes
    let n = 1;
    for (let k = 0; k < 3; k++) {
      const head = h.eng.mark('end', 8000);                  // a cap cut back 0.5 s
      await tick();
      h.backend.answer(n++, 'one');
      await head;
      await h.eng.mark('start');                             // the continuation opens with the tail
      await h.eng.mark('confirm');
      await rerun(h, 0.5, n++, 'two', 600);                  // its first window, tail included, is slow
    }
    const end = h.eng.mark('end');
    await tick();
    h.backend.answer(n, 'two');
    await end;
    await speak(h.eng, 1);
    expect(await startsRerun(h)).toBe(true);                 // live text stays on for the session
  });

  it('nor when that slow first re-run is cut short by the end mark', async () => {
    const h = await liveEngine(true);
    let n = 0;
    for (let k = 0; k < 3; k++) {
      await h.eng.mark('start');
      await speak(h.eng, 0.3);                               // no re-run yet
      const head = h.eng.mark('end', 4000);                  // a cap cut back 0.25 s
      await tick();
      h.backend.answer(n++, 'one');
      await head;
      await h.eng.mark('start');                             // the continuation opens with the tail
      await h.eng.mark('confirm');
      const running = speak(h.eng, 0.5);
      await tick();                                          // its first re-run is running
      h.clock.ms += 600;
      const end = h.eng.mark('end');                         // already over 0.5 s when the end comes
      h.backend.fail(n++, Object.assign(new Error('asr_run: cancelled'), { status: -5 }));
      await running;
      await tick();
      h.backend.answer(n++, 'two');
      await end;
    }
    expect(await startsRerun(h)).toBe(true);
  });

  it("the next segment's first re-run covers the tail", async () => {
    const h = await liveEngine(true);
    await h.eng.mark('start');
    await h.eng.mark('confirm');
    await settleTheCat(h);
    const end = h.eng.mark('end', 8000);
    await tick();
    h.backend.answer(3, 'The cat sat.');
    await end;
    await h.eng.mark('start');
    void speak(h.eng, 0.5);
    await tick();
    expect(h.backend.calls[4].seconds).toBe(1.0);           // the 0.5 s tail + RERUN_FIRST_S
  });
});

describe('two sessions on one model', () => {
  /** Two engines on one pool, both loaded through init on one GateBackend; the clock manual; 1 s of pre-roll fed to each. */
  const twoSessions = async (partials: boolean) => {
    const backend = new GateBackend();
    const clock = { ms: 0 };
    let loads = 0;
    engineSeams.now = () => clock.ms;
    engineSeams.log = () => {};
    engineSeams.resolve = async () => [plan('native_asr', 'cpu', 'q8_0')];
    engineSeams.loadMeasured = async (plans) => { loads++; return [backend, plans[0], null, null]; };
    engineSeams.measureRtf = async () => null;
    const pool = new ModelPool<AsrBackendLike>('asr');
    const a = new AsrEngine(pool);
    const b = new AsrEngine(pool);
    await a.init('m', 'en', 16000, 'auto', null, partials);
    await b.init('m', 'ja', 16000);
    await speak(a, 1);
    await speak(b, 1);
    return { a, b, backend, clock, loads: () => loads };
  };
  type Two = Awaited<ReturnType<typeof twoSessions>>;

  /** `b` cuts a segment whose transcription holds the model until the test answers it; resolves with that call's index. */
  const holdLane = async (h: Two) => {
    await h.b.mark('start');
    void speak(h.b, 1);
    const final = h.b.mark('end');
    await tick();
    const i = h.backend.calls.length - 1;
    expect(h.backend.calls[i].signal).toBeUndefined();       // b's final is the call running
    return { i, final };
  };

  it('a session that takes a model another one loaded says so in the log, once per taking', async () => {
    const logs: string[] = [];
    engineSeams.resolve = async () => [plan('native_asr', 'cpu', 'q8_0')];
    engineSeams.loadMeasured = async (plans) => [new EchoBackend(), plans[0], null, null];
    engineSeams.measureRtf = async () => null;
    engineSeams.log = (level, message) => { logs.push(`${level} ${message}`); };
    const pool = new ModelPool<AsrBackendLike>('asr');
    const [a, b, c] = [new AsrEngine(pool), new AsrEngine(pool), new AsrEngine(pool)];
    await a.init('m', 'en', 16000, 'auto');
    expect(logs.filter((l) => l.includes('reuses'))).toEqual([]);
    await b.init('m', 'ja', 16000, 'auto');                       // the same request
    await c.init('m', 'ja', 16000, 'cpu');                        // another request, resolving to the same load
    expect(logs.filter((l) => l.includes('reuses'))).toEqual([
      'info [engine] ASR reuses a loaded model: model=m device=cpu [requested device=auto]',
      'info [engine] ASR reuses a loaded model: model=m device=cpu [requested device=cpu]',
    ]);
  });

  it('share one load, each calling the model with its own language', async () => {
    const h = await twoSessions(false);
    expect(h.loads()).toBe(1);
    const held = await holdLane(h);
    h.backend.answer(held.i, 'b');
    await held.final;
    await h.a.mark('start');
    void speak(h.a, 0.3);
    const end = h.a.mark('end');
    await tick();
    h.backend.answer(1, 'a');
    await end;
    expect(h.backend.calls).toHaveLength(2);
    await h.a.close();
    expect(h.backend.unloaded).toBe(false);                 // b still holds it
    await h.b.close();
    expect(h.backend.unloaded).toBe(true);
  });

  it("a re-run's measured time excludes its wait on the lane", async () => {
    const h = await twoSessions(true);
    const held = await holdLane(h);
    await h.a.mark('start');
    await h.a.mark('confirm');
    const sent = speak(h.a, 0.5);                            // a's first re-run is due: it waits behind b's call
    await tick();
    expect(h.backend.calls).toHaveLength(1);
    h.clock.ms += 1000;                                      // b's call runs 1 s
    h.backend.answer(held.i, 'b words');
    expect(await held.final).toMatchObject([{ text: 'b words', recognitionTimeMs: 1000 }]);
    await tick();
    expect(h.backend.calls).toHaveLength(2);                 // a's turn
    h.clock.ms += 200;                                       // its own run: 0.2 s
    h.backend.answer(1, 'hello');
    expect(await sent).toMatchObject([{ type: 'partial', text: 'hello', recognitionTimeMs: 200 }]);
    const end = h.a.mark('end');
    await tick();
    h.backend.answer(2, 'hello there');
    const [result] = await end;
    expect(result.rerun).toMatchObject({ runs: 1, p50Ms: 200, maxMs: 200, stopped: false, off: false });
  });

  it("a final's recognitionTimeMs excludes its wait on the lane", async () => {
    const h = await twoSessions(false);
    const held = await holdLane(h);
    await h.a.mark('start');
    void speak(h.a, 0.3);
    const end = h.a.mark('end');                             // queued behind b's call
    await tick();
    expect(h.backend.calls).toHaveLength(1);
    h.clock.ms += 1000;
    h.backend.answer(held.i, 'b words');
    await held.final;
    await tick();
    expect(h.backend.calls).toHaveLength(2);
    h.clock.ms += 300;
    h.backend.answer(1, 'a words');
    expect(await end).toMatchObject([{ type: 'result', text: 'a words', recognitionTimeMs: 300, queuedMs: 1000 }]);
  });

  it('a final still waiting on the lane when its session closes never reaches the model', async () => {
    const h = await twoSessions(false);
    const held = await holdLane(h);
    await h.a.mark('start');
    void speak(h.a, 0.3);
    const end = h.a.mark('end');                             // queued behind b's call
    await tick();
    await h.a.close({ waitUnload: false });                  // a's connection went away
    h.backend.answer(held.i, 'b words');
    await held.final;
    expect(await end).toEqual([]);
    await tick();
    expect(h.backend.calls).toHaveLength(1);                 // only b's call ran
    expect(h.backend.unloaded).toBe(false);                  // b still holds it
  });

  it('a final that did not wait states no queuedMs', async () => {
    const h = await twoSessions(false);
    await h.a.mark('start');
    void speak(h.a, 0.3);
    const end = h.a.mark('end');
    await tick();
    h.clock.ms += 300;
    h.backend.answer(0, 'a words');
    const [result] = await end;
    expect(result).toMatchObject({ type: 'result', text: 'a words', recognitionTimeMs: 300 });
    expect('queuedMs' in result).toBe(false);
  });

  it('a re-run aborted while it waits on the lane never reaches the model, and counts as aborted, not as a strike', async () => {
    const h = await twoSessions(true);
    for (let k = 0; k < RERUN_OFF_STRIKES; k++) {
      const held = await holdLane(h);
      await h.a.mark('start');
      void speak(h.a, 0.5);                                  // a's first re-run is due: it waits behind b's call
      await tick();
      const end = h.a.mark('end');                           // and is aborted while it waits
      h.clock.ms += 1000;
      h.backend.answer(held.i, 'b words');
      await held.final;
      await tick();
      expect(h.backend.calls).toHaveLength(held.i + 2);      // b's call, then a's final: no re-run call
      expect(h.backend.calls[held.i + 1].signal).toBeUndefined();
      h.backend.answer(held.i + 1, 'a words');
      const [result] = await end;
      expect(result.rerun).toMatchObject({ runs: 0, aborted: 1, failed: 0, stopped: false, off: false });
    }
  });
});
