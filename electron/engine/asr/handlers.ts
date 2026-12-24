/**
 * The ASR messages (port of asr_engine.py's handlers): asr_init (loads, routes the connection's binary frames to the
 * engine, and frees the model when the connection closes), asr_flush, and vad_mark (fire-and-forget).
 *
 * Each connection has its own recognition session on the stage's pool: connections asking for the same model share
 * one load (both legs of a call, or a reloaded window's new socket and its old one), and the last one to close
 * unloads it. A frame or mark never waits for a transcription: the engine updates its buffers at once and the result
 * is pushed when its transcription finishes, so the connection keeps taking frames — in order — meanwhile.
 */
import type { Conn } from '../conn';
import { ModelPool } from '../pool';
import { exclusive, register as registerHandler, type EngineState, type Handler } from '../server';
import { AsrEngine, type AsrBackendLike, type AsrEvent } from './engine';
import type { TranscriptStyle } from './backend';
import { SRC_RATE } from './dsp';
import { openSpeakers } from './speakerModel';
import type { SpeakerStream } from './speakers';

/** What the handlers drive: the engine's public surface (a test can stand in a fake). */
export interface AsrEngineLike {
  resolved?: Record<string, unknown> | null;
  resolvesToStreaming?(modelId: string | null, device: string | null, pin?: string | null): Promise<boolean>;
  init(
    modelId: string | null, language: string, sampleRate: number, device: string, pin: string | null, partials: boolean,
    transcriptStyle: TranscriptStyle | null,
  ): Promise<number>;
  initStreaming?(
    modelId: string | null, language: string, sampleRate: number, device: string, pin: string | null, transcriptStyle: TranscriptStyle | null,
  ): Promise<number>;
  feed(bytes: Uint8Array): Promise<AsrEvent[]> | AsrEvent[];
  feedStream?(bytes: Uint8Array | null): AsrEvent[];
  runStream?(send: (m: AsrEvent) => Promise<void>): Promise<void>;
  mark?(event: string, back?: number): Promise<AsrEvent[]> | AsrEvent[];
  flush?(): Promise<AsrEvent[]> | AsrEvent[];
  /** Labels the speakers of an offline session with this stream; `release` runs once they stop. */
  labelSpeakers?(stream: SpeakerStream, release: () => Promise<void> | void, textOnly?: boolean): void;
  /** Where its events go that no frame or mark asked for. */
  onEvents?: ((events: Promise<AsrEvent[]> | AsrEvent[]) => void) | null;
  close?(opts?: { waitUnload?: boolean }): Promise<void> | void;
}

/** The process's ASR-stage pool; its unloads queue on the same chain the inits run in, so an init that lands first keeps the model. */
export function asrPoolOf(state: EngineState): ModelPool<AsrBackendLike> {
  if (!state.asr_pool) state.asr_pool = new ModelPool<AsrBackendLike>('asr', (fn) => exclusive(state, 'load', fn));
  return state.asr_pool as ModelPool<AsrBackendLike>;
}

/** This connection's recognition session, made on first use (`state.makeAsrEngine` lets a test stand in a fake). */
export function asrEngineFor(state: EngineState, conn: Conn): AsrEngineLike {
  let eng = conn.ctx.get('asr_engine') as AsrEngineLike | undefined;
  if (!eng) {
    const make = state.makeAsrEngine as (() => AsrEngineLike) | undefined;
    eng = make ? make() : new AsrEngine(asrPoolOf(state));
    conn.ctx.set('asr_engine', eng);
  }
  return eng;
}

/** The connection's session when it has one; a flush or mark on a connection without one does nothing. */
const sessionOf = (conn: Conn | undefined) => conn?.ctx.get('asr_engine') as AsrEngineLike | undefined;

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Sends a pending batch of `eng`'s events when it arrives; a failure becomes an error message on the connection. A
 * session a re-init has replaced by then says nothing: its text is in the old language or for the old model.
 */
function deliver(conn: Conn | undefined, eng: AsrEngineLike, pending: Promise<AsrEvent[]> | AsrEvent[]): Promise<void> {
  const current = () => sessionOf(conn) === eng;
  return Promise.resolve(pending).then(
    async (events) => {
      for (const e of events) if (current()) await conn?.send(e);
    },
    async (e) => {
      if (current()) await conn?.send({ type: 'error', message: errorText(e) });
    },
  ).catch(() => {});                       // a send that fails has nowhere left to report
}

/**
 * Ends the connection's session when it closes, then waits for its streaming loop: its model unloads unless another
 * connection's session holds it (a reloaded window's new socket inits before the old one's cleanup runs).
 */
async function teardown(conn: Conn): Promise<void> {
  try {
    await sessionOf(conn)?.close?.();
  } catch {
    // best effort
  }
  const task = conn.ctx.get('stream_task') as Promise<void> | undefined;
  if (task) await task.catch(() => {});
}

export const asrInitHandler: Handler = (state, msg, binary, conn) => exclusive(state, 'load', () => initAsr(state, msg, binary, conn));

const initAsr: Handler = async (state, msg, _binary, conn) => {
  // A session lives on its connection (its model is let go when that closes): there is none to own one without it.
  if (!conn) return [{ type: 'error', id: msg.id, message: 'asr_init needs a connection' }, null];
  if (conn.closed) return [null, null];                             // queued behind another init and the client left: no one to own a model
  // A second init replaces this connection's session. The old one lets go without waiting: its unload is queued
  // behind this very init, so re-initialising with the same model keeps its one load; a different model unloads it
  // before loading (ModelPool.dropIdle). Its frames stop with it.
  const old = sessionOf(conn);
  if (old) {
    conn.ctx.delete('asr_engine');
    conn.ctx.delete('on_binary');
    conn.ctx.delete('stream_task');                                 // its loop ended with the close
    try {
      await old.close?.({ waitUnload: false });
    } catch {
      // best effort
    }
  }
  const eng = asrEngineFor(state, conn);
  // Armed before the load, once per connection: a session that took a model and then failed still lets go of it.
  if (!conn.ctx.get('asr_close_armed')) {
    conn.ctx.set('asr_close_armed', true);
    conn.onClose(() => teardown(conn));
  }
  const model = typeof msg.model === 'string' ? msg.model : null;
  const device = typeof msg.device === 'string' ? msg.device : 'auto';
  const language = typeof msg.language === 'string' ? msg.language : '';
  const sampleRate = typeof msg.sampleRate === 'number' ? msg.sampleRate : SRC_RATE;
  const pin = typeof msg.variant === 'string' ? msg.variant : null;   // the user-pinned quant
  const partials = msg.partials === true;                             // live text from offline models; absent = off
  // 'clean' drops fillers on a model that can (cohere_v2); absent or unknown = the model's default.
  const style = msg.transcriptStyle === 'clean' || msg.transcriptStyle === 'verbatim' ? msg.transcriptStyle : null;

  // Resolve the backend's name without loading, so each path loads the model exactly once.
  const streaming = eng.resolvesToStreaming !== undefined && await eng.resolvesToStreaming(model, device, pin);
  let ms: number;
  let labels: Record<string, unknown> = {};
  if (streaming) {
    ms = await eng.initStreaming!(model, language, sampleRate, device, pin, style);
    conn.ctx.set('on_binary', (data: Uint8Array) => eng.feedStream!(data));
    conn.ctx.set('stream_task', eng.runStream!((m) => conn.send(m)));
  } else {
    ms = await eng.init(model, language, sampleRate, device, pin, partials, style);
    conn.ctx.set('on_binary', (data: Uint8Array) => {
      void deliver(conn, eng, eng.feed(data));
      return [];
    });
    // Who speaks (`speakers`): a session that cannot have labels runs without them and says why. `textOnly`: the
    // client neither translates nor speaks the text.
    if (msg.speakers === true && eng.labelSpeakers) {
      const opened = await openSpeakers(state, String(eng.resolved?.device ?? 'cpu'));
      if ('stream' in opened) {
        eng.onEvents = (events) => { void deliver(conn, eng, events); };
        eng.labelSpeakers(opened.stream, opened.release, msg.textOnly === true);
        labels = { speakersDevice: opened.device };
      } else labels = { speakersOff: opened };
    }
  }
  return [{ type: 'ready', id: msg.id, loadTimeMs: ms, ...(eng.resolved ?? {}), ...labels }, null];
};

export const asrFlushHandler: Handler = async (_state, msg, _binary, conn) => {
  const eng = sessionOf(conn);
  for (const out of await (eng?.flush?.() ?? [])) await conn.send(out);
  return [{ type: 'ok', id: msg.id }, null];
};

/**
 * A client VAD edge: no id and no reply; an end mark's result is pushed when its transcription finishes. An end may
 * carry `back`, 16 kHz samples: the turn detector cut a speech cap back at a pause that far before the mark.
 */
export const vadMarkHandler: Handler = async (_state, msg, _binary, conn) => {
  const eng = sessionOf(conn);
  if (!eng) return [null, null];
  void deliver(conn, eng, eng.mark?.(String(msg.event ?? ''), typeof msg.back === 'number' ? msg.back : undefined) ?? []);
  return [null, null];
};

export function register(state: EngineState): void {
  asrPoolOf(state);
  registerHandler(state, 'asr_init', asrInitHandler);
  registerHandler(state, 'asr_flush', asrFlushHandler);
  registerHandler(state, 'vad_mark', vadMarkHandler);
}
