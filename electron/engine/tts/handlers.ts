/**
 * The TTS messages (port of tts_engine.py's handlers): tts_init, set_voice, tts_generate, tts_cancel, list_tts_voices.
 *
 * Each leg of a session (`speaker`, `participant`; a settings `preview` is a third) has its own engine — its own loaded
 * model and voice — kept on the connection that ran its tts_init (`conn.ctx`) and registered in `state.tts_legs` by
 * leg. A tts_init for a leg another connection holds takes it over: that connection's generation stops and its engine
 * closes, and its later set_voice / tts_generate / tts_cancel get not_owner (so does a connection that never ran
 * tts_init). A generation — streaming or one-shot — runs in the background with its own AbortController, so the
 * connection stays free for tts_cancel (a connection's messages are handled one at a time): a streaming one pushes
 * tts_chunk … tts_done, a one-shot one pushes its PCM and tts_generate_result, or nothing once cancelled. A new
 * tts_generate supersedes the running one; the connection closing stops it at once and frees its engine.
 */
import type { Conn } from '../conn';
import { exclusive, register as registerHandler, type EngineState, type Handler } from '../server';
import { TtsEngine } from './engine';
import { listBuiltinVoices, type VoicesEngine } from './voices';

/** What the handlers drive: the engine's public surface (a test can stand in a fake). */
export interface TtsEngineLike extends Partial<VoicesEngine> {
  readonly sampleRate?: number;
  readonly streaming?: boolean;
  resolved?: Record<string, unknown> | null;
  init?(modelId: string | null, device: string, language: string, pin: string | null): Promise<number> | number;
  setVoice?(audio: Float32Array, sampleRate: number, refText: string | null, signal?: AbortSignal): Promise<void> | void;
  setBuiltinVoice?(name: string, signal?: AbortSignal): Promise<void> | void;
  generate?(text: string, speed: number, signal?: AbortSignal): Promise<[Uint8Array, number]>;
  generateStream?(text: string, speed: number, send: (m: Record<string, unknown>, b?: Uint8Array | null) => Promise<void>, signal: AbortSignal | undefined, msgId: unknown): Promise<void>;
  cancelActive?(): void;
  close?(): Promise<void> | void;
}

/** A leg's engine and the connection that holds it. */
export interface TtsLeg {
  readonly conn: Conn;
  readonly eng: TtsEngineLike;
}

/** The legs' engines by leg (`speaker`, `participant`, `preview`). */
export function ttsLegsOf(state: EngineState): Map<string, TtsLeg> {
  if (!state.tts_legs) state.tts_legs = new Map<string, TtsLeg>();
  return state.tts_legs as Map<string, TtsLeg>;
}

/** A call without a connection (the dispatcher run in-process) keeps its engine here instead of on `conn.ctx`. */
function ctxOf(state: EngineState, conn?: Conn | null): Map<string, unknown> {
  if (conn) return conn.ctx;
  if (!state.tts_noconn_ctx) state.tts_noconn_ctx = new Map<string, unknown>();
  return state.tts_noconn_ctx as Map<string, unknown>;
}

/** The engine this connection loaded and still holds; none before its tts_init, or once another connection took its leg. */
export function ttsEngineFor(state: EngineState, conn?: Conn | null): TtsEngineLike | undefined {
  return ctxOf(state, conn).get('tts_engine') as TtsEngineLike | undefined;
}

const legOf = (v: unknown): string => (v === 'participant' || v === 'preview' ? v : 'speaker');

/** The generation running on a connection. */
export interface ActiveGeneration {
  readonly mid: unknown;
  readonly controller: AbortController;
  readonly task: Promise<void>;
}

export const activeOf = (conn: Conn): ActiveGeneration | undefined => conn.ctx.get('tts_active') as ActiveGeneration | undefined;

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const notOwner = (id: unknown, type: string) => ({ type: 'error', id, message: `not_owner: ${type} from a connection that does not own the loaded TTS model` });
/** Stops the connection's running generation and closes an engine (cancelling its backend's newest synth first). */
async function release(conn: Conn | null | undefined, eng: TtsEngineLike): Promise<void> {
  if (conn) activeOf(conn)?.controller.abort();
  try {
    eng.cancelActive?.();
  } catch {
    // close() below still frees it
  }
  try {
    await eng.close?.();
  } catch {
    // best effort
  }
}

/**
 * Frees what the connection holds when it closes: its generation stops, its engine closes, and its leg's row goes —
 * unless another connection has taken that leg since (the row is then theirs).
 */
export async function ttsTeardown(state: EngineState, conn: Conn | null): Promise<void> {
  const ctx = ctxOf(state, conn);
  const eng = ctx.get('tts_engine') as TtsEngineLike | undefined;
  if (conn) activeOf(conn)?.controller.abort();
  if (!eng) return;
  ctx.delete('tts_engine');
  const legs = ttsLegsOf(state);
  const leg = ctx.get('tts_leg') as string | undefined;
  if (leg !== undefined && legs.get(leg)?.conn === conn) legs.delete(leg);
  await release(null, eng);
}

/**
 * A connection's close: its speech stops now; its engine unloads on the inits' queue, after any load in flight, whose
 * memory reading would otherwise count this unload as its own saving. (An init's own teardown stays inline: it already
 * holds that queue.)
 */
async function closeLeg(state: EngineState, conn: Conn): Promise<void> {
  activeOf(conn)?.controller.abort();
  try {
    (conn.ctx.get('tts_engine') as TtsEngineLike | undefined)?.cancelActive?.();
  } catch {
    // the teardown below still closes it
  }
  await exclusive(state, 'load', () => ttsTeardown(state, conn));
}

export const ttsInitHandler: Handler = (state, msg, binary, conn) => exclusive(state, 'load', () => initTts(state, msg, binary, conn));

const initTts: Handler = async (state, msg, _binary, conn) => {
  if (conn?.closed) return [null, null];                            // queued behind another init and the client left: no one to own a model
  const leg = legOf(msg.leg);
  const legs = ttsLegsOf(state);
  const ctx = ctxOf(state, conn);
  if (conn && !ctx.get('tts_teardown_armed')) {                    // once per connection: it closes whichever engine is current then
    ctx.set('tts_teardown_armed', true);
    conn.onClose(() => closeLeg(state, conn));
  }
  // This connection's previous engine goes first (whichever leg it served), then the leg's current holder, if another
  // connection: both free their model before the new one loads.
  await ttsTeardown(state, conn ?? null);
  const holder = legs.get(leg);
  if (holder && holder.conn !== conn) {
    legs.delete(leg);
    holder.conn.ctx.delete('tts_engine');                           // taken over: its later calls get not_owner
    await release(holder.conn, holder.eng);
  }
  const make = state.makeTtsEngine as ((ledgerKey: string) => TtsEngineLike) | undefined;
  const eng = make ? make('tts|' + leg) : new TtsEngine('tts|' + leg);
  let ms: number;
  try {
    ms = await eng.init!(typeof msg.model === 'string' ? msg.model : null, str(msg.device, 'auto'), str(msg.language), typeof msg.variant === 'string' ? msg.variant : null);
  } catch (e) {
    // A step after the load that threw (the language, the RTF probe): the engine is never registered, so nothing else
    // would free its model or its `tts|<leg>` ledger claim.
    await release(null, eng);
    throw e;
  }
  ctx.set('tts_engine', eng);
  ctx.set('tts_leg', leg);
  if (conn) legs.set(leg, { conn, eng });
  return [{ type: 'ready', id: msg.id, sampleRate: eng.sampleRate, loadTimeMs: ms, ...(eng.resolved ?? {}) }, null];
};

/** Aborts the moment the connection's socket closes; one per connection. */
function closeSignal(conn: Conn): AbortSignal {
  let signal = conn.ctx.get('tts_close_signal') as AbortSignal | undefined;
  if (!signal) {
    const controller = new AbortController();
    void conn.waitClosed().then(() => controller.abort());
    signal = controller.signal;
    conn.ctx.set('tts_close_signal', signal);
  }
  return signal;
}

// A first voice may warm the model up here, and the close's cleanups wait for the handler in flight, so the signal cancels
// that warm-up: before it starts, or at a streaming synth's next chunk. An offline synth runs to its end (node/src/tts.cpp).
export const setVoiceHandler: Handler = async (state, msg, binaryIn, conn) => {
  const eng = ttsEngineFor(state, conn);
  if (!eng) return [notOwner(msg.id, 'set_voice'), null];
  const name = msg.voice;
  const signal = conn ? closeSignal(conn) : undefined;
  if (name) {
    await eng.setBuiltinVoice!(String(name), signal);
  } else {
    let audio = new Float32Array(0);
    if (binaryIn && binaryIn.byteLength > 0) {
      if (binaryIn.byteLength % 4 !== 0) throw new Error('buffer size must be a multiple of element size');
      audio = new Float32Array(binaryIn.slice().buffer);              // copied: the frame need not be 4-byte aligned
    }
    const sampleRate = typeof msg.sampleRate === 'number' ? msg.sampleRate : 24000;
    await eng.setVoice!(audio, sampleRate, typeof msg.refText === 'string' ? msg.refText : null, signal);
  }
  return [{ type: 'ok', id: msg.id }, null];
};

/** Arms, once per connection, the abort of its running generation the moment its socket closes. */
function armCloseAbort(conn: Conn): void {
  if (conn.ctx.get('tts_close_armed')) return;
  conn.ctx.set('tts_close_armed', true);
  void conn.waitClosed().then(() => activeOf(conn)?.controller.abort());
}

export const ttsGenerateHandler: Handler = async (state, msg, _binary, conn) => {
  const eng = ttsEngineFor(state, conn);
  const text = str(msg.text);
  const speed = typeof msg.speed === 'number' ? msg.speed : 1.0;
  const mid = msg.id;
  if (!eng) return [notOwner(mid, 'tts_generate'), null];
  if (!conn) {
    const [pcm, ms] = await eng.generate!(text, speed);
    return [{ type: 'tts_generate_result', id: mid, sampleRate: eng.sampleRate, generationTimeMs: ms, samples: pcm.length / 2 }, pcm];
  }
  const prior = activeOf(conn);
  if (prior) {                                                        // superseded: stop it before starting the next
    prior.controller.abort();
    eng.cancelActive?.();
  }
  armCloseAbort(conn);
  const controller = new AbortController();
  const send = (m: Record<string, unknown>, b?: Uint8Array | null) => conn.send(m, b ?? null);
  const run = async () => {
    if (eng.streaming) {
      await eng.generateStream!(text, speed, send, controller.signal, mid);
      return;
    }
    try {
      const [pcm, ms] = await eng.generate!(text, speed, controller.signal);
      if (controller.signal.aborted) return;                         // cancelled: no result
      await send({ type: 'tts_generate_result', id: mid, sampleRate: eng.sampleRate, generationTimeMs: ms, samples: pcm.length / 2 }, pcm);
    } catch (e) {
      if (!controller.signal.aborted) await send({ type: 'error', id: mid, message: errorText(e) });
    }
  };
  const entry: ActiveGeneration = {
    mid,
    controller,
    task: run().catch(() => {}).finally(() => {
      if (activeOf(conn) === entry) conn.ctx.delete('tts_active');
    }),
  };
  conn.ctx.set('tts_active', entry);
  return [null, null];
};

export const ttsCancelHandler: Handler = async (state, msg, _binary, conn) => {
  const mid = msg.id;
  const eng = ttsEngineFor(state, conn);
  if (!eng && conn) return [notOwner(mid, 'tts_cancel'), null];
  const active = conn ? activeOf(conn) : undefined;
  if (active && mid !== undefined && mid !== null && active.mid === mid) {
    active.controller.abort();
    eng?.cancelActive?.();
  }
  return [{ type: 'ok', id: mid }, null];
};

export const listTtsVoicesHandler: Handler = async (state, msg) => {
  const model = typeof msg.model === 'string' ? msg.model : null;
  // Any loaded leg's engine holding that model can list its voices, and without a model any loaded one, the user's own
  // leg first; otherwise the card's load-free presets.
  const legs = ttsLegsOf(state);
  const own = legs.get('speaker');
  let loaded: VoicesEngine | null = null;
  for (const { eng } of own ? [own, ...legs.values()] : legs.values()) {
    if (eng.isLoaded && (model === null || eng.modelId === model)) {
      loaded = eng as VoicesEngine;
      break;
    }
  }
  const voices = await listBuiltinVoices(model, loaded);
  return [{ type: 'list_tts_voices_result', id: msg.id, voices }, null];
};

export function register(state: EngineState): void {
  registerHandler(state, 'tts_init', ttsInitHandler);
  registerHandler(state, 'set_voice', setVoiceHandler);
  registerHandler(state, 'tts_generate', ttsGenerateHandler);
  registerHandler(state, 'tts_cancel', ttsCancelHandler);
  registerHandler(state, 'list_tts_voices', listTtsVoicesHandler);
}
