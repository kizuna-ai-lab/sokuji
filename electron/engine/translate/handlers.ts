/**
 * The translation messages (port of translate_engine.py's handlers): translate_init and translate.
 *
 * Each translate call owns an AbortController, kept in its connection's set; the moment that connection's socket
 * closes, its calls — and only its calls — are aborted, mid-generation, and get no reply. (The connection's onClose
 * cleanups would only run once the call in flight had returned, so the abort hangs on waitClosed().) Each connection
 * has its own translation session on the stage's pool; connections asking for the same model share one load, and the
 * last one to close unloads it.
 */
import { ledgerEffectiveReserve } from '../accel/ledger';
import { seams } from '../accel/seams';
import type { Conn } from '../conn';
import { exclusive, register as registerHandler, type EngineState, type Handler } from '../server';
import { ModelPool } from '../pool';
import { TranslateEngine, type TranslateBackendLike } from './engine';

/** What the handlers drive: the engine's public surface (a test can stand in a fake). */
export interface TranslateEngineLike {
  resolved?: Record<string, unknown> | null;
  init(modelId: string | null, sourceLang: string, targetLang: string, device: string, reservedBytes: number, pin: string | null): Promise<number> | number;
  translate(text: string, systemPrompt: string, wrapTranscript: boolean, opts: { signal?: AbortSignal; onPartial?: (text: string) => void }): Promise<[string, number]> | [string, number];
  close?(opts?: { waitUnload?: boolean }): Promise<void> | void;
}

/** The process's translate-stage pool; its unloads queue on the same chain the inits run in, so an init that lands first keeps the model. */
export function translatePoolOf(state: EngineState): ModelPool<TranslateBackendLike> {
  if (!state.translate_pool) state.translate_pool = new ModelPool<TranslateBackendLike>('translate', (fn) => exclusive(state, 'load', fn));
  return state.translate_pool as ModelPool<TranslateBackendLike>;
}

/** A call without a connection (the dispatcher run in-process) keeps its engine here instead of on `conn.ctx`. */
function ctxOf(state: EngineState, conn?: Conn): Map<string, unknown> {
  if (conn) return conn.ctx;
  if (!state.translate_noconn_ctx) state.translate_noconn_ctx = new Map<string, unknown>();
  return state.translate_noconn_ctx as Map<string, unknown>;
}

/** This connection's translation session, made on first use (a translate before any init then answers "not loaded"). */
export function translateEngineFor(state: EngineState, conn?: Conn): TranslateEngineLike {
  const ctx = ctxOf(state, conn);
  let eng = ctx.get('translate_engine') as TranslateEngineLike | undefined;
  if (!eng) {
    const make = state.makeTranslateEngine as (() => TranslateEngineLike) | undefined;
    eng = make ? make() : new TranslateEngine(translatePoolOf(state));
    ctx.set('translate_engine', eng);
  }
  return eng;
}

const str = (v: unknown, fallback = '') => (typeof v === 'string' ? v : fallback);
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Frees the connection's session: its model unloads when no other connection holds it. */
export async function translateTeardown(state: EngineState, conn?: Conn): Promise<void> {
  const eng = ctxOf(state, conn).get('translate_engine') as TranslateEngineLike | undefined;
  if (!eng) return;
  try {
    await eng.close?.();
  } catch {
    // best effort
  }
}

export const translateInitHandler: Handler = (state, msg, binary, conn) => exclusive(state, 'load', () => initTranslate(state, msg, binary, conn));

const initTranslate: Handler = async (state, msg, _binary, conn) => {
  if (conn?.closed) return [null, null];                            // queued behind another init and the client left: nobody to own the model
  const ctx = ctxOf(state, conn);
  // A second init replaces this connection's session. The old one lets go without waiting: its unload is queued
  // behind this very init, so re-initialising with the same model keeps its one load.
  const old = ctx.get('translate_engine') as TranslateEngineLike | undefined;
  if (old) {
    ctx.delete('translate_engine');
    try {
      await old.close?.({ waitUnload: false });
    } catch {
      // best effort
    }
  }
  const eng = translateEngineFor(state, conn);
  // A stage already loaded reserves nothing (its memory is out of every free reading); one not loaded yet reserves
  // its download size.
  const planned: Record<string, number> = {};
  for (const [stage, key] of [['asr', 'asrModel'], ['tts', 'ttsModel']] as const) {
    const id = msg[key];
    if (typeof id === 'string' && id) planned[stage] = seams.modelSize(id) ?? 0;
  }
  const reserve = ledgerEffectiveReserve('translate', planned);
  const ms = await eng.init(typeof msg.model === 'string' ? msg.model : null, str(msg.sourceLang), str(msg.targetLang), str(msg.device, 'auto'), reserve, typeof msg.variant === 'string' ? msg.variant : null);
  if (conn && !ctx.get('translate_close_armed')) {                 // once per connection: it closes whichever session is current then
    ctx.set('translate_close_armed', true);
    conn.onClose(() => translateTeardown(state, conn));
  }
  return [{ type: 'ready', id: msg.id, loadTimeMs: ms, ...(eng.resolved ?? {}) }, null];
};

/** This connection's translate calls in flight; the first call on a connection arms the abort-on-close. */
function callsOf(conn: Conn): Set<AbortController> {
  let calls = conn.ctx.get('translate_calls') as Set<AbortController> | undefined;
  if (!calls) {
    const set = new Set<AbortController>();
    calls = set;
    conn.ctx.set('translate_calls', set);
    void conn.waitClosed().then(() => {
      for (const c of set) c.abort();
    });
  }
  return calls;
}

export const translateHandler: Handler = async (state, msg, _binary, conn) => {
  const text = str(msg.text);
  const eng = translateEngineFor(state, conn);
  const controller = new AbortController();
  const calls = conn ? callsOf(conn) : null;
  calls?.add(controller);
  if (conn?.closed) controller.abort();
  let reported = false;
  const onPartial = conn
    ? (partial: string) => {
      conn.send({ type: 'translate_partial', text: partial }).catch((e) => {
        if (reported) return;                       // one report per request
        reported = true;
        seams.log('error', `[engine] translate_partial send failed: ${errorText(e)}`);
      });
    }
    : undefined;
  try {
    const [translated, ms] = await eng.translate(text, str(msg.systemPrompt), Boolean(msg.wrapTranscript), { signal: controller.signal, onPartial });
    if (controller.signal.aborted && conn?.closed) return [null, null];   // the client is gone: nothing to answer
    return [{ type: 'translate_result', id: msg.id, sourceText: text, translatedText: translated, inferenceTimeMs: ms }, null];
  } catch (e) {
    if (conn?.closed) {
      seams.log('error', `[engine] translate cancel-on-disconnect: the call in flight failed: ${errorText(e)}`);
      return [null, null];
    }
    throw e;
  } finally {
    calls?.delete(controller);
  }
};

export function register(state: EngineState): void {
  translatePoolOf(state);
  registerHandler(state, 'translate_init', translateInitHandler);
  registerHandler(state, 'translate', translateHandler);
}
