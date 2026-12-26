// @vitest-environment node
/**
 * The TTS handlers (ported from sidecar/tests/test_tts_engine.py): tts_init and its teardown, set_voice, background
 * generation (streaming and one-shot), tts_cancel, supersede, one engine per leg and the take-over between
 * connections, list_tts_voices; then real connections — the owner disconnecting mid-stream, a cancelled one-shot.
 */
import '../test/env';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ledgerClaim, ledgerOther, ledgerReset } from '../accel/ledger';
import { Conn } from '../conn';
import type { Plan } from '../planner';
import { attach, createState, handleMessage, type EngineState } from '../server';
import type { OnChunk } from './backend';
import { dspSeams, restoreDspSeams } from './dsp';
import { TtsEngine, engineSeams, restoreEngineSeams, type TtsBackendLike } from './engine';
import { activeOf, register, ttsEngineFor, ttsLegsOf, ttsTeardown } from './handlers';

class FakeSocket extends EventEmitter {
  readyState = 1;
  sent: Array<string | Uint8Array> = [];
  send(data: string | Uint8Array, cb?: (err?: Error) => void) {
    this.sent.push(data);
    cb?.();
  }
  message(data: string) {
    this.emit('message', Buffer.from(data), false);
  }
  close() {
    this.readyState = 3;
    this.emit('close');
  }
  json(): Array<Record<string, any>> {
    return this.sent.filter((s) => typeof s === 'string').map((s) => JSON.parse(String(s)));
  }
  types(): string[] {
    return this.json().map((m) => m.type);
  }
}

const plan = (backend: string, ttsFamily = '') => ({ backend, tier: 'cpu', device: 'cpu', computeType: 'fp32', artifact: 'repo', rank: 1, config: { ttsFamily } } as unknown as Plan);

/** A streaming backend whose chunks wait for release() after the first, honouring the abort between chunks. */
function streamBackend() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const b = {
    STREAMING: true, CLONES: true, voice: null as unknown, builtin: null as unknown, cancels: 0, signals: [] as Array<AbortSignal | undefined>, gated: false,
    release,
    setVoice(a: Float32Array, sr: number, refText?: string) { b.voice = [a.length, sr, refText]; },
    setBuiltinVoice(n: string) { b.builtin = n; },
    cancel() { b.cancels++; },
    generate: async (): Promise<[Float32Array, number, number]> => [new Float32Array(24000).fill(1), 24000, 30],
    generateStream: async (_t: string, _s: number, signal: AbortSignal | undefined, onChunk: OnChunk) => {
      b.signals.push(signal);
      for (let i = 0; i < 3; i++) {
        if (signal?.aborted) return;
        onChunk(new Float32Array(8000).fill(1), 24000, 1);
        if (i === 0 && b.gated) await gate;
      }
    },
    unload() {},
  };
  return b;
}

/** A one-shot backend whose synth waits for release(), rejecting once aborted as the addon does. */
function oneShotBackend() {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  const b = {
    STREAMING: false, CLONES: false, signals: [] as Array<AbortSignal | undefined>, gated: false, release, unloads: 0,
    generate: async (_t: string, _s?: number, signal?: AbortSignal): Promise<[Float32Array, number, number]> => {
      b.signals.push(signal);
      if (b.gated) await gate;
      if (signal?.aborted) throw new Error('sk_tts_synth: cancelled (status -5)');
      return [new Float32Array(16000).fill(1), 16000, 50];
    },
    unload() { b.unloads++; },
  };
  return b;
}

const stub = (backends: TtsBackendLike[], p = plan('fake')) => {
  engineSeams.resolveTts = async () => [p];
  engineSeams.loadMeasured = async () => [backends.shift()!, p, null, null];
  engineSeams.measureRtfTts = async () => 0.1;
};
/** A state whose engines are made by `make` (default: real TtsEngines, whose backends the engine seams stub). */
const stateWith = (make?: (ledgerKey: string) => unknown): EngineState => {
  const state = createState();
  if (make) state.makeTtsEngine = make;
  register(state);
  return state;
};
const connOf = () => {
  const socket = new FakeSocket();
  return { socket, conn: new Conn(socket) };
};
const call = (state: EngineState, m: Record<string, unknown>, conn?: Conn, binary: Uint8Array | null = null) => handleMessage(state, JSON.stringify(m), binary, conn);
const settled = async (conn: Conn) => { await activeOf(conn)?.task; };

beforeEach(() => {
  dspSeams.resample = (pcm, _c, from, to) => new Float32Array(Math.round(pcm.length * to / from)).fill(pcm[0] ?? 0);
});
afterEach(() => {
  restoreEngineSeams();
  restoreDspSeams();
});

describe('tts_init', () => {
  it('answers ready at 24 kHz with the resolved plan and family', async () => {
    stub([streamBackend()], plan('fake', 'supertonic'));
    const { conn } = connOf();
    const [reply] = await call(stateWith(), { type: 'tts_init', id: 1, model: 'supertonic-3' }, conn);
    expect(reply).toMatchObject({ type: 'ready', id: 1, sampleRate: 24000, streaming: true, clones: true, family: 'supertonic', rtf: 0.1 });
  });

  it('hands the variant to the resolver as the pin', async () => {
    let pin: string | null | undefined;
    stub([oneShotBackend()]);
    engineSeams.resolveTts = async (_m, _o, p) => { pin = p; return [plan('fake')]; };
    await call(stateWith(), { type: 'tts_init', id: 1, model: 'piper-en-amy', variant: 'bf16' }, connOf().conn);
    expect(pin).toBe('bf16');
  });
});

describe('set_voice', () => {
  it('a name is a built-in voice', async () => {
    const b = streamBackend();
    stub([b]);
    const state = stateWith();
    const { conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    expect((await call(state, { type: 'set_voice', id: 2, voice: 'Ava' }, conn))[0]).toEqual({ type: 'ok', id: 2 });
    expect(b.builtin).toBe('Ava');
  });

  it('otherwise the binary frame is the clip, with its rate and reference text', async () => {
    const b = streamBackend();
    stub([b]);
    const state = stateWith();
    const { conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    const clip = new Uint8Array(new Float32Array(2400).fill(1).buffer);
    await call(state, { type: 'set_voice', id: 2, sampleRate: 24000, refText: 'hi' }, conn, clip);
    expect(b.voice).toEqual([2400, 24000, 'hi']);
  });

  it('a missing reference text is none; unknown fields fall to the clip path with an empty clip at 24 kHz', async () => {
    const calls: unknown[] = [];
    const state = stateWith(() => ({ init: async () => 1, setBuiltinVoice: (n: string) => calls.push(['builtin', n]), setVoice: (a: Float32Array, sr: number, t: string | null) => calls.push(['clip', a.length, sr, t]) }));
    const { conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    await call(state, { type: 'set_voice', id: 3, sampleRate: 24000 }, conn, new Uint8Array(new Float32Array(240).buffer));
    expect((await call(state, { type: 'set_voice', id: 9, sid: 5 }, conn))[0]).toEqual({ type: 'ok', id: 9 });
    expect(calls).toEqual([['clip', 240, 24000, null], ['clip', 0, 24000, null]]);
  });

  // The first voice of a model that needs one warms it up inside this request, and the close's cleanups wait for it.
  it.each(['a name', 'a clip'])('%s: the socket closing aborts what the voice started, at once', async (kind) => {
    let signal: AbortSignal | undefined;
    const until = (s?: AbortSignal) => { signal = s; return new Promise<void>((r) => { s?.addEventListener('abort', () => r()); }); };
    let closed = 0;
    const state = stateWith(() => ({
      sampleRate: 24000, resolved: null, init: async () => 1, close: () => { closed++; },
      setBuiltinVoice: (_n: string, s?: AbortSignal) => until(s),
      setVoice: (_a: Float32Array, _sr: number, _t: string | null, s?: AbortSignal) => until(s),
    }));
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(JSON.stringify({ type: 'tts_init', id: 1 }));
    await h.settled();
    socket.message(JSON.stringify({ type: 'set_voice', id: 2, ...(kind === 'a name' ? { voice: 'Ava' } : { sampleRate: 24000 }) }));
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal!.aborted).toBe(false);
    socket.close();
    await h.done;
    expect([signal!.aborted, closed]).toEqual([true, 1]);
  });

  it('a connection that never ran tts_init gets not_owner', async () => {
    const state = stateWith(() => ({ init: async () => 1, setBuiltinVoice() {} }));
    const [reply] = await call(state, { type: 'set_voice', id: 4, voice: 'Ava' }, connOf().conn);
    expect(reply).toMatchObject({ type: 'error', id: 4 });
    expect(String(reply?.message)).toContain('not_owner');
  });
});

describe('tts_generate', () => {
  it('one-shot: the PCM and tts_generate_result are pushed, sampleRate 24000', async () => {
    stub([oneShotBackend()]);
    const state = stateWith();
    const { socket, conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    expect((await call(state, { type: 'tts_generate', id: 'g2', text: 'hello' }, conn))).toEqual([null, null]);
    await settled(conn);
    const result = socket.json().find((m) => m.type === 'tts_generate_result')!;
    expect(result).toMatchObject({ id: 'g2', sampleRate: 24000, generationTimeMs: 50, samples: 24000 });
    const pcm = socket.sent.find((s) => typeof s !== 'string') as Uint8Array;
    expect(pcm.length / 2).toBe(result.samples);
  });

  it('streaming: runs in the background and pushes chunks then done', async () => {
    stub([streamBackend()]);
    const state = stateWith();
    const { socket, conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    expect(await call(state, { type: 'tts_generate', id: 'g3', text: 'hello' }, conn)).toEqual([null, null]);
    expect(activeOf(conn)?.mid).toBe('g3');
    await settled(conn);
    expect(socket.types().filter((t) => t !== 'ready')).toEqual(['tts_chunk', 'tts_chunk', 'tts_chunk', 'tts_done']);
    expect(activeOf(conn)).toBeUndefined();                           // cleaned up when done
  });

  it('a new generation supersedes the running one', async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const { socket, conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    await call(state, { type: 'tts_generate', id: 'prior', text: 'a' }, conn);
    const prior = activeOf(conn)!;
    await call(state, { type: 'tts_generate', id: 'new', text: 'b' }, conn);
    expect([prior.controller.signal.aborted, b.cancels, activeOf(conn)?.mid]).toEqual([true, 1, 'new']);
    b.release();
    await prior.task;
    await settled(conn);
    expect(activeOf(conn)).toBeUndefined();
    expect(socket.json().filter((m) => m.type === 'tts_done').map((m) => m.id)).toEqual(['prior', 'new']);
  });

  it('tts_cancel stops the running stream: fewer chunks, still tts_done', async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const { socket, conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    await call(state, { type: 'tts_generate', id: 'g4', text: 'hello' }, conn);
    await vi.waitFor(() => expect(socket.types()).toContain('tts_chunk'));
    expect((await call(state, { type: 'tts_cancel', id: 'g4' }, conn))[0]).toEqual({ type: 'ok', id: 'g4' });
    expect([b.signals[0]?.aborted, b.cancels]).toEqual([true, 1]);
    b.release();
    await settled(conn);
    const types = socket.types();
    expect(types.filter((t) => t === 'tts_chunk').length).toBeLessThan(3);
    expect(types.filter((t) => t === 'tts_done')).toHaveLength(1);
  });

  it('one-shot generation can be cancelled: its signal aborts and no tts_generate_result is sent', async () => {
    const b = oneShotBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const { socket, conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    await call(state, { type: 'tts_generate', id: 'g5', text: 'hello' }, conn);
    await call(state, { type: 'tts_cancel', id: 'g5' }, conn);
    expect(b.signals[0]?.aborted).toBe(true);
    b.release();
    await settled(conn);
    expect(socket.types()).not.toContain('tts_generate_result');
    expect(socket.types()).not.toContain('error');
  });

  it('a stale or unknown id cancels nothing', async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const { conn } = connOf();
    await call(state, { type: 'tts_init', id: 1 }, conn);
    await call(state, { type: 'tts_generate', id: 'current', text: 'x' }, conn);
    expect((await call(state, { type: 'tts_cancel', id: 'stale-id' }, conn))[0]).toEqual({ type: 'ok', id: 'stale-id' });
    expect([activeOf(conn)!.controller.signal.aborted, b.cancels]).toEqual([false, 0]);
    expect((await call(state, { type: 'tts_cancel', id: 'current' }))[0]).toEqual({ type: 'ok', id: 'current' });   // no connection
    expect(b.cancels).toBe(0);
    b.release();
    await settled(conn);
  });
});

describe('ownership', () => {
  // the owner/other split is by connection: the engine is whichever one the connection loaded
  it("another connection may neither generate nor cancel the owner's stream", async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const owner = connOf();
    const other = connOf();
    await call(state, { type: 'tts_init', id: 1 }, owner.conn);
    const [intrude, bin] = await call(state, { type: 'tts_generate', id: 'intruder', text: 'hi' }, other.conn);
    expect(bin).toBeNull();
    expect(intrude).toMatchObject({ type: 'error', id: 'intruder' });
    expect(String(intrude?.message)).toContain('not_owner');
    expect(activeOf(other.conn)).toBeUndefined();
    await call(state, { type: 'tts_generate', id: 'owner-stream', text: 'hi' }, owner.conn);
    const [cancel] = await call(state, { type: 'tts_cancel', id: 'owner-stream' }, other.conn);
    expect(String(cancel?.message)).toContain('not_owner');
    expect(activeOf(owner.conn)!.controller.signal.aborted).toBe(false);
    b.release();
    await settled(owner.conn);
    expect(owner.socket.types().filter((t) => t === 'tts_chunk')).toHaveLength(3);
  });

  it('a tts_init from another connection for the same leg loads afresh and takes the leg', async () => {
    const [b1, b2] = [oneShotBackend(), oneShotBackend()];
    stub([b1, b2]);
    const state = stateWith();
    const first = connOf();
    const second = connOf();
    await call(state, { type: 'tts_init', id: 1 }, first.conn);
    await call(state, { type: 'tts_init', id: 2 }, second.conn);
    expect((ttsEngineFor(state, second.conn) as TtsEngine).backend).toBe(b2);
    expect(b1.unloads).toBe(1);
    expect(String((await call(state, { type: 'tts_generate', id: 'stale', text: 'hi' }, first.conn))[0]?.message)).toContain('not_owner');
    await call(state, { type: 'tts_generate', id: 'fresh', text: 'hi' }, second.conn);
    await settled(second.conn);
    expect(second.socket.types()).toContain('tts_generate_result');
  });
});

describe('legs', () => {
  /** Engines that record their ledger key and the voice they were given; each init counts. */
  const recorder = () => {
    const made: Array<{ key: string; voice: unknown; inits: number; closes: number; modelId: string | null; isLoaded: boolean }> = [];
    const make = (key: string) => {
      const e = {
        key, voice: null as unknown, inits: 0, closes: 0, modelId: null as string | null, isLoaded: false, sampleRate: 24000, resolved: null,
        init: async (model: string | null) => { e.inits++; e.modelId = model; e.isLoaded = true; return 1; },
        setBuiltinVoice(n: string) { e.voice = n; },
        listBuiltinVoices: () => [`voice-of-${e.key}`],
        close() { e.closes++; e.isLoaded = false; },
      };
      made.push(e);
      return e;
    };
    return { made, make };
  };

  it('two legs load two engines, each applying its own voice', async () => {
    const { made, make } = recorder();
    const state = stateWith(make);
    const a = connOf();
    const b = connOf();
    await call(state, { type: 'tts_init', id: 1, leg: 'speaker' }, a.conn);
    await call(state, { type: 'tts_init', id: 2, leg: 'participant' }, b.conn);
    expect(made.map((e) => e.key)).toEqual(['tts|speaker', 'tts|participant']);
    await call(state, { type: 'set_voice', id: 3, voice: 'Ava' }, a.conn);
    await call(state, { type: 'set_voice', id: 4, voice: 'Bella' }, b.conn);
    expect(made.map((e) => e.voice)).toEqual(['Ava', 'Bella']);
    expect([...ttsLegsOf(state).keys()]).toEqual(['speaker', 'participant']);
  });

  it('absent leg is speaker', async () => {
    const { made, make } = recorder();
    const state = stateWith(make);
    await call(state, { type: 'tts_init', id: 1 }, connOf().conn);
    await call(state, { type: 'tts_init', id: 2, leg: 'bogus' }, connOf().conn);
    expect(made.map((e) => e.key)).toEqual(['tts|speaker', 'tts|speaker']);
    expect(made.map((e) => e.closes)).toEqual([1, 0]);                // the second took the speaker leg from the first
  });

  it("a new tts_init for a leg closes the other connection's engine for that leg", async () => {
    const { made, make } = recorder();
    const state = stateWith(make);
    const a = connOf();
    const b = connOf();
    await call(state, { type: 'tts_init', id: 1, leg: 'speaker' }, a.conn);
    await call(state, { type: 'tts_init', id: 2, leg: 'speaker' }, b.conn);
    expect(made.map((e) => e.closes)).toEqual([1, 0]);
    const [reply] = await call(state, { type: 'tts_generate', id: 'g', text: 'hi' }, a.conn);
    expect(String(reply?.message)).toContain('not_owner');
    expect(String((await call(state, { type: 'set_voice', id: 5, voice: 'x' }, a.conn))[0]?.message)).toContain('not_owner');
    expect(String((await call(state, { type: 'tts_cancel', id: 'g' }, a.conn))[0]?.message)).toContain('not_owner');
    expect(ttsLegsOf(state).get('speaker')?.conn).toBe(b.conn);
    // the taken-over connection closing leaves the new holder alone
    a.socket.close();
    a.conn.markClosed();
    for (const cb of a.conn.takeCleanups()) await cb();
    expect(made[1].closes).toBe(0);
    expect(ttsLegsOf(state).get('speaker')?.conn).toBe(b.conn);
    // and it can take the leg back
    await call(state, { type: 'tts_init', id: 6, leg: 'speaker' }, connOf().conn);
    expect(made.map((e) => e.closes)).toEqual([1, 1, 0]);
  });

  it('a take-over stops the other connection\'s running generation', async () => {
    const b1 = streamBackend();
    b1.gated = true;
    stub([b1, streamBackend()]);
    const state = stateWith();
    const a = connOf();
    await call(state, { type: 'tts_init', id: 1, leg: 'participant' }, a.conn);
    await call(state, { type: 'tts_generate', id: 'g', text: 'hi' }, a.conn);
    const running = activeOf(a.conn)!;
    await call(state, { type: 'tts_init', id: 2, leg: 'participant' }, connOf().conn);
    expect(running.controller.signal.aborted).toBe(true);
    b1.release();
    await running.task;
  });

  it('a preview loads its own engine and leaves the session\'s legs alone', async () => {
    const { made, make } = recorder();
    const state = stateWith(make);
    const a = connOf();
    const p = connOf();
    await call(state, { type: 'tts_init', id: 1, leg: 'speaker' }, a.conn);
    await call(state, { type: 'tts_init', id: 2, leg: 'participant' }, a.conn);   // the same connection moves legs: replaces its engine
    await call(state, { type: 'tts_init', id: 3, leg: 'preview' }, p.conn);
    expect(made.map((e) => [e.key, e.closes])).toEqual([['tts|speaker', 1], ['tts|participant', 0], ['tts|preview', 0]]);
    p.conn.markClosed();
    for (const cb of p.conn.takeCleanups()) await cb();
    expect(made.map((e) => e.closes)).toEqual([1, 0, 1]);
    expect([...ttsLegsOf(state).keys()]).toEqual(['participant']);
  });

  it('a second tts_init on a connection aborts its generation and closes its previous engine', async () => {
    const b1 = streamBackend();
    b1.gated = true;
    stub([b1, streamBackend()]);
    const state = stateWith();
    const a = connOf();
    await call(state, { type: 'tts_init', id: 1 }, a.conn);
    await call(state, { type: 'tts_generate', id: 'g', text: 'hi' }, a.conn);
    const running = activeOf(a.conn)!;
    await call(state, { type: 'tts_init', id: 2 }, a.conn);
    expect(running.controller.signal.aborted).toBe(true);
    expect(ttsLegsOf(state).size).toBe(1);
    b1.release();
    await running.task;
  });

  it('list_tts_voices answers from the loaded engine with that model', async () => {
    const { make } = recorder();
    const state = stateWith(make);
    await call(state, { type: 'tts_init', id: 1, leg: 'speaker', model: 'm-a' }, connOf().conn);
    await call(state, { type: 'tts_init', id: 2, leg: 'participant', model: 'm-b' }, connOf().conn);
    expect((await call(state, { type: 'list_tts_voices', id: 3, model: 'm-b' }))[0]).toEqual({ type: 'list_tts_voices_result', id: 3, voices: ['voice-of-tts|participant'] });
    expect((await call(state, { type: 'list_tts_voices', id: 4, model: 'm-a' }))[0]).toEqual({ type: 'list_tts_voices_result', id: 4, voices: ['voice-of-tts|speaker'] });
  });

  it("list_tts_voices without a model answers from a loaded engine, the user's own leg first", async () => {
    const { make } = recorder();
    const state = stateWith(make);
    await call(state, { type: 'tts_init', id: 1, leg: 'participant', model: 'm-b' }, connOf().conn);
    expect((await call(state, { type: 'list_tts_voices', id: 2 }))[0]).toEqual({ type: 'list_tts_voices_result', id: 2, voices: ['voice-of-tts|participant'] });
    await call(state, { type: 'tts_init', id: 3, leg: 'speaker', model: 'm-a' }, connOf().conn);
    expect((await call(state, { type: 'list_tts_voices', id: 4 }))[0]).toEqual({ type: 'list_tts_voices_result', id: 4, voices: ['voice-of-tts|speaker'] });
  });
});

describe('teardown', () => {
  it('cancels the active generation before closing, and closes even when the cancel throws', async () => {
    const order: string[] = [];
    let cancel: () => void = () => order.push('cancelActive');
    const state = stateWith(() => ({ init: async () => 1, cancelActive: () => cancel(), close: () => { order.push('close'); } }));
    const a = connOf();
    await call(state, { type: 'tts_init', id: 1 }, a.conn);
    await ttsTeardown(state, a.conn);
    expect(order).toEqual(['cancelActive', 'close']);
    order.length = 0;
    cancel = () => { throw new Error('boom'); };
    const b = connOf();
    await call(state, { type: 'tts_init', id: 2 }, b.conn);
    await ttsTeardown(state, b.conn);
    expect(order).toEqual(['close']);
    expect(ttsLegsOf(state).size).toBe(0);
  });

  it('closing the connection that loaded the model frees it', async () => {
    let closed = 0;
    const state = stateWith(() => ({ sampleRate: 24000, resolved: null, init: async () => 1, close: () => { closed++; } }));
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(JSON.stringify({ type: 'tts_init', id: 1, model: 'moss-tts-nano' }));
    await h.settled();
    socket.close();
    await h.done;
    expect(closed).toBe(1);
    expect(ttsLegsOf(state).size).toBe(0);
  });

  it("a leg that disconnects while another leg loads stops speaking at once and unloads after that load", async () => {
    const order: string[] = [];
    let openGate!: () => void;
    const gate = new Promise<void>((r) => { openGate = r; });
    const state = stateWith((key) => ({
      sampleRate: 24000, resolved: null,
      init: async () => { if (key === 'tts|participant') { order.push('participant load starts'); await gate; order.push('participant load ends'); } return 1; },
      cancelActive: () => { order.push(`${key} cancel`); },
      close: () => { order.push(`${key} close`); },
    }));
    const a = new FakeSocket();
    const ha = attach(state, a, () => {});
    a.message(JSON.stringify({ type: 'tts_init', id: 1, leg: 'speaker', model: 'm' }));
    await ha.settled();
    const b = new FakeSocket();
    const hb = attach(state, b, () => {});
    b.message(JSON.stringify({ type: 'tts_init', id: 1, leg: 'participant', model: 'm' }));
    await vi.waitFor(() => expect(order).toContain('participant load starts'));
    a.close();
    await vi.waitFor(() => expect(order).toContain('tts|speaker cancel'));
    expect(order).not.toContain('tts|speaker close');                 // its unload waits for the load in flight
    openGate();
    await ha.done;
    await hb.settled();
    expect(order).toEqual(['participant load starts', 'tts|speaker cancel', 'participant load ends', 'tts|speaker cancel', 'tts|speaker close']);
    b.close();
    await hb.done;
  });

  it('stops streaming when the owner disconnects', async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(JSON.stringify({ type: 'tts_init', id: 1 }));
    socket.message(JSON.stringify({ type: 'tts_generate', id: 's1', text: 'hello' }));
    await h.settled();
    await vi.waitFor(() => expect(socket.types()).toContain('tts_chunk'));
    const eng = [...ttsLegsOf(state).values()][0].eng as TtsEngine;
    socket.close();
    await vi.waitFor(() => expect(b.signals[0]?.aborted).toBe(true), { timeout: 100 });
    const sentAtClose = socket.sent.length;
    b.release();
    await h.done;
    expect(socket.sent.length).toBe(sentAtClose);                     // nothing more reaches a closed connection
    expect(eng.isLoaded).toBe(false);                                 // the owner's teardown freed the model
  });
});

describe('a connection closing while its next tts_init is blocked', () => {
  it('aborts the running generation at once, not when the init finishes', async () => {
    const b = streamBackend();
    b.gated = true;
    stub([b]);
    const state = stateWith();
    const socket = new FakeSocket();
    const h = attach(state, socket, () => {});
    socket.message(JSON.stringify({ type: 'tts_init', id: 1 }));
    await h.settled();
    socket.message(JSON.stringify({ type: 'tts_generate', id: 'g', text: 'hello' }));
    await h.settled();
    await vi.waitFor(() => expect(socket.types()).toContain('tts_chunk'));
    // another connection's init holds the 'load' lock; this connection's second tts_init queues behind it
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    state.makeTtsEngine = () => ({ init: async () => { await gate; return 1; }, close() {} });
    const holder = call(state, { type: 'tts_init', id: 9, leg: 'preview' }, connOf().conn);
    socket.message(JSON.stringify({ type: 'tts_init', id: 2 }));
    socket.close();
    await vi.waitFor(() => expect(b.signals[0]?.aborted).toBe(true), { timeout: 100 });
    release();
    await holder;
    b.release();
    await h.done;
  });
});

describe('a queued init whose connection has closed', () => {
  it('loads nothing and unloads nothing', async () => {
    let inits = 0;
    let closed = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const state = stateWith(() => ({ sampleRate: 24000, resolved: null, init: async () => { inits++; if (inits === 1) await gate; return 1; }, close: () => { closed++; } }));
    const a = connOf();
    const b = connOf();
    const first = call(state, { type: 'tts_init', id: 1 }, a.conn);
    const second = call(state, { type: 'tts_init', id: 2, leg: 'participant' }, b.conn);
    await new Promise((r) => setTimeout(r, 10));
    b.conn.markClosed();
    release();
    const [, [reply]] = await Promise.all([first, second]);
    expect(reply).toBeNull();
    expect(inits).toBe(1);
    expect(closed).toBe(0);
  });
});

describe('a tts_init that fails after its model loaded', () => {
  it('releases the model and its ledger claim, and registers nothing', async () => {
    ledgerReset();
    const b = Object.assign(oneShotBackend(), { setLanguage() { throw new Error('unsupported language: xx'); } });
    const p = plan('fake');
    engineSeams.resolveTts = async () => [p];
    engineSeams.loadMeasured = async (_plans, key) => { ledgerClaim(key, 1_000_000); return [b, p, null, null]; };
    engineSeams.measureRtfTts = async () => 0.1;
    const state = stateWith();
    const { conn } = connOf();
    await expect(call(state, { type: 'tts_init', id: 1, model: 'm', language: 'xx', leg: 'participant' }, conn)).rejects.toThrow(/unsupported language/);
    expect(b.unloads).toBe(1);
    expect(ledgerOther('')).toBe(0);                                  // the tts|participant claim is gone
    expect([ttsEngineFor(state, conn), ttsLegsOf(state).size]).toEqual([undefined, 0]);
  });
});

describe('concurrent inits', () => {
  it('two tts_inits at once load one after the other', async () => {
    let running = 0;
    let maxRunning = 0;
    const state = stateWith(() => ({ sampleRate: 24000, resolved: null, init: async () => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setTimeout(r, 30)); running--; return 1; }, close: () => {} }));
    await Promise.all([call(state, { type: 'tts_init', id: 1, leg: 'speaker' }, connOf().conn), call(state, { type: 'tts_init', id: 2, leg: 'participant' }, connOf().conn)]);
    expect(maxRunning).toBe(1);
  });
});

describe('list_tts_voices', () => {
  it('passes the model and the loaded engine through', async () => {
    const state = stateWith(() => ({ isLoaded: true, modelId: 'moss-tts-nano', init: async () => 1, listBuiltinVoices: () => ['Ava', 'Bella'] }));
    await call(state, { type: 'tts_init', id: 0, model: 'moss-tts-nano' }, connOf().conn);
    const [reply] = await call(state, { type: 'list_tts_voices', id: 1, model: 'moss-tts-nano' });
    expect(reply).toEqual({ type: 'list_tts_voices_result', id: 1, voices: ['Ava', 'Bella'] });
  });
});
