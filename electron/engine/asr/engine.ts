/**
 * Mark-driven ASR (port of asr_engine.AsrEngine), one connection's recognition session. The client's VAD owns
 * segmentation and sends start/end/cancel marks; the engine buffers audio between them and transcribes (offline), or
 * feeds a stream continuously or per utterance (streaming). Python ran every step on its one event loop, so audio and
 * marks were handled strictly in arrival order; here the same order is kept by doing every buffer update synchronously
 * when the frame or mark arrives:
 *
 * - offline: a cut snapshots its segment at once and queues the transcription on a serial chain, so frames keep
 *   arriving (and landing in the right segment) while an earlier segment is still being transcribed; results come
 *   out in cut order. With live text on, the open segment is also re-run during speech, on the same chain and only
 *   when nothing else is on it, and each re-run's hypothesis becomes a partial through the segment's commit rule;
 * - streaming: frames and marks go into one queue that a single loop drains in order, as Python's run_stream did.
 *
 * The session holds its own buffers, live text, streams, language and transcript style, and a reference on a model in
 * the stage's pool: connections that resolve to the same model share one load. Every call that runs on the model (a
 * transcription, a stream's feed or end) waits its turn in the entry's lane, so two sessions never run on it at once,
 * and the times reported or judged start when the call's turn does.
 */
import { makeBackend, type AsrResult } from '../backends';
import { measureRtf } from '../accel/bench';
import { loadMeasured } from '../accel/loader';
import { probe } from '../accel/probe';
import { resolve } from '../accel/resolve';
import { seams } from '../accel/seams';
import type { Plan } from '../planner';
import { ModelPool, requestKey, type Loaded, type PoolEntry } from '../pool';
import type { AsrStreamLike, TranscriptStyle } from './backend';
import './backend';
import { asrModel } from '../catalog';
import { Commit } from './commit';
import { SRC_RATE, downsampleInt16ToF32_16k } from './dsp';
import { SpeakerTracker, type SpeakerStream } from './speakers';
import { createSourceCutter, type SourceCutter } from '../../../src/lib/translation/cutter';

export const TARGET_RATE = 16000;
/** Gated-streaming pre-roll: the client's VAD confirms speech 0.3–0.6 s after the onset; replay this much. */
export const PREROLL_SAMPLES = Math.trunc(0.7 * TARGET_RATE);
/** The offline pre-roll (absorbs start-mark skew). */
export const RING_SAMPLES = Math.trunc(0.7 * TARGET_RATE);
/** Backstop against a lost end mark (the client cuts at 20 s). */
export const OFFLINE_CAP_SAMPLES = 30 * TARGET_RATE;
/** Live text: an utterance's first re-run once this much audio (s) follows its start mark. */
export const RERUN_FIRST_S = 0.5;
/** Then the next one Δ = clamp(4 × r, RERUN_MIN_S, RERUN_MAX_S) after the previous window's end; r = its wall time (s). */
export const RERUN_MIN_S = 0.5;
export const RERUN_MAX_S = 2;
/** A re-run slower than this (s) ends the utterance's re-runs; when it was the utterance's first, it counts a strike. */
export const RERUN_STOP_S = 0.5;
/** This many utterances in a row with a slow first re-run turn re-runs off for the rest of the session. */
export const RERUN_OFF_STRIKES = 3;

/**
 * Always-stream salvages a stream that died under it and opens another. This many in a row dying before they said
 * anything are given up: the connection is told once (an `error` without an id, as for a failed stream end), and no
 * stream opens again until its next start mark. A further stream on a shared model that gets no session dies on its
 * first frame, and so would every reopen, each retrying the allocation under the model's lock and holding up the
 * other leg's frames. One death alone is still salvaged and reopened, as it always was.
 */
export const DEAD_STREAMS_MAX = 2;

/** Audio lengths (s) a GPU plan runs once on quiet tone at init, so the driver compiles its pipelines before `ready`. */
export const WARMUP_SECONDS = [1, 2, 3, 5, 7, 10, 13, 19] as const;

/** What an utterance's re-runs cost, attached to its `result` event while the session's `partials` is on. */
export interface RerunStats {
  /** Re-runs that finished. */
  runs: number;
  /** Re-runs cut short by an end, cancel, backstop or close. */
  aborted: number;
  /** Re-runs that threw. */
  failed: number;
  /** Median and largest wall time (ms) of the finished runs. */
  p50Ms: number | null;
  maxMs: number | null;
  /** The smallest and largest interval Δ (ms) used, the first one included. */
  intervalMs: [number, number] | null;
  /** A run over RERUN_STOP_S ended this utterance's re-runs. */
  stopped: boolean;
  /** Re-runs are off for the session. */
  off: boolean;
}

export type AsrEvent = Record<string, unknown>;
export type Send = (msg: AsrEvent) => Promise<void>;
type Mode = 'always_stream' | 'per_utterance';
type QueueItem = Uint8Array | { mark: string } | null;

/** A live-text partial: settled + tentative text, the settled part's length, its run's timing, the segment number. */
type PartialEvent = { type: 'partial'; text: string; stableLen: number; durationMs: number; recognitionTimeMs: number; seg: number; piece?: number };

/** The open segment's live text (offline, partials on), from its start mark to its end, cancel or backstop. */
interface Utterance {
  /** The segment number its partials carry: offline start marks since init, 1-based. */
  seg: number;
  commit: Commit;
  /** The turn detector said the segment counts: partials go out as they come, not withheld. */
  confirmed: boolean;
  /** The segment length (samples, pre-roll included) at which the next re-run is due. */
  nextLen: number;
  /** The current interval Δ (s). */
  delta: number;
  /** Re-runs whose outcome was used: finished, or thrown (its wall time counts for the stop rule). */
  runs: number;
  /** A re-run over RERUN_STOP_S ended this utterance's re-runs. */
  stopped: boolean;
  /**
   * A too-slow first re-run counts a strike. Not when the segment opened with a cut-back tail: its first window is up
   * to 3 s longer than the shortest one the strike rule judges the device by.
   */
  strikes: boolean;
  /** Stats: re-runs that finished (`runs` counts only those whose outcome was used), their times, and the rest. */
  finished: number;
  aborted: number;
  failed: number;
  times: number[];
  minDelta: number;
  maxDelta: number;
  /** Aborts the running re-run. */
  controller: AbortController | null;
  /** The latest partial, withheld until confirm. */
  pending: PartialEvent | null;
  /** When (`engineSeams.now()`, ms) `pending` was withheld. */
  pendingAt: number;
  /** The last partial sent: an unchanged one is not sent again. */
  lastSent: PartialEvent | null;
  /**
   * Speaker labels on: the client translates the settled text a sentence at a time by this same rule, so what it has
   * sent, up to `sentTo` in the settled text, is known here and is not moved to another person's segment.
   */
  sentences: SourceCutter | null;
  sentTo: number;
}

/** What the engine needs of a backend: the batch half, and the stream half for a streaming one. */
export interface AsrBackendLike {
  readonly STREAMING?: boolean;
  transcribe(samples: Float32Array, language: string | null, opts?: { signal?: AbortSignal; transcriptStyle?: TranscriptStyle }): Promise<AsrResult>;
  openStream?(language: string | null, opts?: { transcriptStyle?: TranscriptStyle }): AsrStreamLike;
  unload?(): Promise<void> | void;
}

/** What init reads, patched by tests (Python's monkeypatching of accel). */
const DEFAULTS = {
  resolve: (modelId: string, override: string, pin: string | null): Promise<Plan[]> => resolve(modelId, override, null, pin),
  loadMeasured: (plans: readonly Plan[], ledgerKey: string) => loadMeasured(plans, ledgerKey) as Promise<[unknown, Plan, string | null, number | null]>,
  measureRtf: (backend: unknown, plan: Plan, modelId: string) => measureRtf(backend, plan, modelId, probe()),
  makeBackend: (name: string): unknown => makeBackend(name),
  now: (): number => performance.now(),
  log: (level: 'debug' | 'info' | 'warn' | 'error', message: string): void => seams.log(level, message),
};
export const engineSeams = { ...DEFAULTS };
export function restoreEngineSeams(): void {
  Object.assign(engineSeams, DEFAULTS);
}

/** Python's queue.Queue for the streaming loop: put never blocks; get waits for the next item. */
export class AudioQueue {
  private readonly items: QueueItem[] = [];
  private readonly waiters: Array<(item: QueueItem) => void> = [];
  put(item: QueueItem): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter(item);
    else this.items.push(item);
  }
  get(): Promise<QueueItem> {
    if (this.items.length > 0) return Promise.resolve(this.items.shift() as QueueItem);
    return new Promise((resolveItem) => this.waiters.push(resolveItem));
  }
  getNowait(): QueueItem | undefined {
    return this.items.shift();
  }
  size(): number {
    return this.items.length;
  }
  empty(): boolean {
    return this.items.length === 0;
  }
}

const concat = (parts: readonly Float32Array[], total?: number): Float32Array => {
  const out = new Float32Array(total ?? parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Splits chunks at sample `at`: the chunks before it (views of them), and the rest as one array. */
const splitAt = (parts: readonly Float32Array[], at: number): [Float32Array[], Float32Array] => {
  const head: Float32Array[] = [];
  const tail: Float32Array[] = [];
  let n = 0;
  for (const p of parts) {
    if (n + p.length <= at) head.push(p);
    else if (n >= at) tail.push(p);
    else {
      head.push(p.subarray(0, at - n));
      tail.push(p.subarray(at - n));
    }
    n += p.length;
  }
  return [head, concat(tail)];
};

const isMark = (item: QueueItem): item is { mark: string } => item !== null && !(item instanceof Uint8Array);

export class AsrEngine {
  language: string | null = null;
  /** asr_init's `transcriptStyle`, given to every run and stream open; null = the model's default. */
  transcriptStyle: TranscriptStyle | null = null;
  resolved: Record<string, unknown> | null = null;
  srcRate = SRC_RATE;
  streaming = false;

  // Offline (mark-driven) segmentation.
  inSpeech = false;
  seg: Float32Array[] = [];
  segLen = 0;
  /** First sample (16 kHz, since init) of the open segment. */
  segStart = 0;
  fedTotal = 0;
  /** The pre-roll ring, fed only while not in speech. */
  ring: Float32Array[] = [];
  ringLen = 0;
  /** The ring holds the tail of a cap cut back at a pause (the next segment's start), not ordinary pre-roll. */
  private ringTail = false;
  /** The transcriptions queued by cuts and re-runs, one after another. */
  private transcriptions: Promise<unknown> = Promise.resolve();
  /** Jobs on `transcriptions` not yet done (finals and re-runs): a re-run starts only when there are none. */
  private chainJobs = 0;
  /** Live text: re-run the open segment during speech (asr_init's `partials`). */
  private partials = false;
  /** The first re-runs of RERUN_OFF_STRIKES utterances in a row were too slow: no re-runs for the rest of the session. */
  private rerunsOff = false;
  /** Consecutive utterances whose first re-run was too slow. */
  private slowFirstRuns = 0;
  /** Offline start marks since init. */
  private segNo = 0;
  /** The open segment's live text: only in speech, and only with partials on. */
  private utt: Utterance | null = null;

  // Streaming.
  preroll: Float32Array[] = [];
  prerollLen = 0;
  mode: Mode = 'always_stream';
  stream: AsrStreamLike | null = null;
  /** Text drained since the last cut (the always-stream partial). */
  pending = '';
  /** The per-utterance partial. */
  partialAcc: string[] = [];
  uttStartSample = 0;
  sampleCursor = 0;
  /** The gated mode's per-utterance backstop counter. */
  uttFed = 0;
  /** Speech in the current stream (the 20 s run-on cap). */
  speechSamples = 0;
  stop = false;
  audioQ: AudioQueue | null = null;
  /** Always-stream: streams in a row that died before they said anything (see {@link DEAD_STREAMS_MAX}). */
  private deadStreams = 0;
  /** The connection has been told its streams keep dying; told again only once a stream has said something. */
  private deadSaid = false;
  private closing = false;
  /** Counts inits: a re-run started by an earlier init can tell its session has been replaced. */
  private gen = 0;
  private loop: Promise<void> | null = null;
  /** This session's reference on its model in the pool; null before init and after close. */
  private entry: PoolEntry<AsrBackendLike> | null = null;

  // Speaker labels (offline).
  private speakers: SpeakerTracker | null = null;
  /** Its text carries `seg` and `piece`: labels were on at init, whether or not they still run. */
  private labelled = false;
  /** Nothing translates or speaks this session's text: no sentence has to stay where it was first shown. */
  private textOnly = false;
  /** Which piece of the segment is open: a change of speaker starts a new one. */
  private piece = 0;
  /** The turn detector said the open segment counts. */
  private confirmed = false;
  /** Settled words that moved to the next person's segment. */
  private movedWords = 0;
  private releaseSpeakers: (() => Promise<void> | void) | null = null;
  /** Where events go that no frame or mark asked for: labels, and the text a change of speaker cuts. */
  onEvents: ((events: Promise<AsrEvent[]> | AsrEvent[]) => void) | null = null;

  constructor(private readonly pool: ModelPool<AsrBackendLike> = new ModelPool<AsrBackendLike>('asr')) {}

  /** The model this session runs on, shared with every session that took the same one. */
  get backend(): AsrBackendLike | null {
    return this.entry?.backend ?? null;
  }

  /** Milliseconds this init spent: near 0 when it took a model another session (or an earlier init) already loaded. */
  async init(
    modelId: string | null = null, language = '', sampleRate = SRC_RATE, device = 'auto', pin: string | null = null, partials = false,
    transcriptStyle: TranscriptStyle | null = null,
  ): Promise<number> {
    const t0 = engineSeams.now();
    this.gen += 1;                       // before close(): a re-run of the previous session is now stale
    // Let go of the prior model without waiting for its unload: on a pool whose unloads queue behind the caller's own
    // chain, waiting here would never finish.
    await this.close({ waitUnload: false });
    this.srcRate = Math.trunc(Number(sampleRate));
    this.streaming = false;
    this.resetOffline();
    this.partials = partials;
    this.rerunsOff = false;
    this.slowFirstRuns = 0;
    this.segNo = 0;
    this.language = language || null;    // before the load: a warm-up runs with this session's language and style
    this.transcriptStyle = transcriptStyle;
    const id = modelId || 'sense-voice';
    const dev = device || 'auto';
    this.entry = await this.take(id, dev, pin, async (plans, key) => {
      const [loaded, plan, notice, mem] = await engineSeams.loadMeasured(plans, key);
      const backend = loaded as AsrBackendLike;
      const rtf = await engineSeams.measureRtf(backend, plan, id);
      const resolved: Record<string, unknown> = { backend: plan.backend, device: plan.device, computeType: plan.computeType };
      if (plan.device !== 'cpu') resolved.warmupMs = await this.warmUp(backend, id);
      if (rtf !== null) resolved.rtf = Math.round(rtf * 1000) / 1000;
      if (mem !== null) resolved.memoryBytes = mem;
      if (notice) resolved.fallbackReason = notice;
      engineSeams.log('info', `[engine] ASR ready: model=${id} backend=${plan.backend} device=${plan.device} compute=${plan.computeType}`
        + (rtf ? ` rtf=${rtf.toFixed(3)} (~${Math.round(1 / rtf)}x realtime)` : '') + `  [requested device=${dev}]`);
      return { backend, resolved };
    });
    this.resolved = this.entry.resolved;
    return Math.trunc(engineSeams.now() - t0);
  }

  /**
   * The model for this request: the pool's entry it already maps to, else resolved and taken from the pool, which runs
   * `load` only when no session holds that model yet.
   */
  private async take(
    modelId: string, device: string, pin: string | null, load: (plans: readonly Plan[], key: string) => Promise<Loaded<AsrBackendLike>>,
  ): Promise<PoolEntry<AsrBackendLike>> {
    const rk = requestKey(modelId, device, pin);
    const reused = this.pool.reuse(rk);
    if (reused) return this.reusing(reused, modelId, device);
    let plans = await engineSeams.resolve(modelId, device, pin);
    // A model no session holds any more (this connection's previous one, its unload queued behind this init) goes before
    // a different one loads, and the plan is made again: it read the device's free memory with that model still in it.
    const unloadFailed = (e: unknown) => engineSeams.log('warn', `[engine] ASR unload failed: ${e instanceof Error ? e.message : String(e)}`);
    while (await this.pool.dropIdle(plans[0], unloadFailed)) plans = await engineSeams.resolve(modelId, device, pin);
    let loaded = false;
    const entry = await this.pool.acquire(rk, plans, (key) => {
      loaded = true;
      return load(plans, key);
    });
    return loaded ? entry : this.reusing(entry, modelId, device);
  }

  /** The model another session (or an earlier init) loaded, taken again: one line for support. */
  private reusing(entry: PoolEntry<AsrBackendLike>, modelId: string, device: string): PoolEntry<AsrBackendLike> {
    engineSeams.log('info', `[engine] ASR reuses a loaded model: model=${modelId} device=${String(entry.resolved.device)} [requested device=${device}]`);
    return entry;
  }

  /**
   * A GPU plan compiles pipelines the first time it sees an input size (the driver caches them on disk): run quiet
   * tone through every length a final or re-run may have, before `ready`, so none stalls behind it. Whisper always
   * encodes 30 s, so once. A failure stops the warm-up and is only logged. It runs inside the pool's load, before the
   * entry is stored, so no other session can reach the model yet and it needs no turn in the lane. Answers its ms.
   */
  private async warmUp(backend: AsrBackendLike, modelId: string): Promise<number> {
    const t0 = engineSeams.now();
    const seconds = asrModel(modelId)?.graphFamily === 'whisper' ? WARMUP_SECONDS.slice(0, 1) : WARMUP_SECONDS;
    let runs = 0;
    try {
      for (const s of seconds) {
        const tone = new Float32Array(s * TARGET_RATE);
        for (let i = 0; i < tone.length; i++) tone[i] = 0.05 * Math.sin((2 * Math.PI * 220 * i) / TARGET_RATE);
        await backend.transcribe(tone, this.language, this.styleOpts());
        runs += 1;
      }
    } catch (e) {
      engineSeams.log('warn', `[engine] ASR warm-up failed after ${runs} runs: ${e instanceof Error ? e.message : String(e)}`);
    }
    const ms = Math.trunc(engineSeams.now() - t0);
    engineSeams.log('info', `[engine] ASR warm-up: ${runs} runs in ${ms} ms`);
    return ms;
  }

  /**
   * Runs `fn` when this session's turn on its model comes: one call on a shared model at a time, in arrival order.
   * Only for calls that run on the model (a stream's feed and end, and the init's wait for its stream's open); a
   * stream's open and abort return at once — the addon queues the native open and close on the model's own worker, in
   * the order they were made.
   */
  private inLane<T>(fn: () => Promise<T> | T): Promise<T> {
    const entry = this.entry;
    if (entry === null) return Promise.reject(new Error('the ASR model is not loaded (asr_init first)'));
    return entry.lane(async () => fn());
  }

  /**
   * Labels this offline session's speakers with `stream`, from its first frame on; `release` runs once they stop.
   * Text events carry `seg` and `piece` from here; `speaker` says who a piece belongs to, as often as that changes.
   * `textOnly`: nothing translates or speaks the text, so any settled word may move to the person who said it.
   */
  labelSpeakers(stream: SpeakerStream, release: () => Promise<void> | void, textOnly = false): void {
    this.labelled = true;
    this.textOnly = textOnly;
    this.releaseSpeakers = release;
    this.speakers = new SpeakerTracker(stream, {
      split: (sample) => this.splitAtSpeaker(sample),
      person: (seg, piece, person) => this.onEvents?.([{ type: 'speaker', seg, piece, person }]),
      off: (reason, message) => {
        engineSeams.log('warn', `[engine] speaker labels stopped (${reason}): ${message}`);
        void this.stopSpeakers();
        this.onEvents?.([{ type: 'speakers_off', reason, message }]);
      },
    });
  }

  private stopSpeakers(): Promise<void> | void {
    const { speakers, releaseSpeakers } = this;
    this.speakers = null;
    this.releaseSpeakers = null;
    if (speakers === null) return;
    speakers.close();
    const { splits, late } = speakers.stats;
    engineSeams.log('info', `[engine] speaker labels: ${splits} changes cut, ${late} found too late, ${this.movedWords} settled words moved`);
    return releaseSpeakers?.();
  }

  private resetOffline(): void {
    this.piece = 0;
    this.confirmed = false;
    this.inSpeech = false;
    this.seg = [];
    this.segLen = 0;
    this.segStart = 0;
    this.fedTotal = 0;
    this.ring = [];
    this.ringLen = 0;
    this.ringTail = false;
  }

  /**
   * Ends the session and lets go of its model; the pool unloads the model when no other session holds it. Idempotent;
   * run at the start of each init and when the session's connection closes. A running re-run is aborted first; a
   * running streaming loop is stopped (after the item it is on), then this session's open stream is aborted and its
   * buffers cleared. A transcription already running finishes on the model it was cut for; one still waiting its
   * turn is dropped.
   * `waitUnload: false` returns without waiting for that unload (a caller inside the pool's queue would wait on itself).
   */
  async close(opts: { waitUnload?: boolean } = {}): Promise<void> {
    this.dropUtterance();
    const speakersReleased = this.stopSpeakers();
    this.labelled = false;
    this.movedWords = 0;
    this.stop = true;
    this.closing = true;
    this.audioQ?.put(null);
    // A newer init on this engine may take over while this close waits for the loop: what is in the engine then is
    // that session's, and is not this close's to free or clear.
    const gen = this.gen;
    if (this.loop !== null) await this.loop;
    if (this.gen !== gen) return;
    this.loop = null;
    const stream = this.stream;
    this.stream = null;
    if (stream !== null) {
      try {
        stream.abort();
      } catch {
        // best effort
      }
    }
    this.resetOffline();
    this.streaming = false;
    const entry = this.entry;
    this.entry = null;
    if (entry === null) return;
    const released = this.pool.release(entry).catch((e: unknown) => {
      engineSeams.log('warn', `[engine] ASR unload failed: ${e instanceof Error ? e.message : String(e)}`);
    });
    if (opts.waitUnload !== false) await Promise.all([released, speakersReleased]);
  }

  /**
   * Offline audio: rolls into the pre-roll ring while not in speech, else extends the open segment. The buffers change
   * now; the promise resolves with a backstop cut's result, or a re-run's partial, if this frame started one.
   */
  feed(bytes: Uint8Array): Promise<AsrEvent[]> {
    const x = downsampleInt16ToF32_16k(bytes, this.srcRate);
    this.fedTotal += x.length;
    this.speakers?.audio(x);
    if (!this.inSpeech) {
      this.ring.push(x);
      this.ringLen += x.length;
      while (this.ring.length > 1 && this.ringLen - this.ring[0].length >= RING_SAMPLES) this.ringLen -= this.ring.shift()!.length;
      return Promise.resolve([]);
    }
    this.seg.push(x);
    this.segLen += x.length;
    if (this.segLen >= OFFLINE_CAP_SAMPLES) {
      // A lost end mark: transcribe what there is and stay in speech; live text goes on for the same segment.
      const utt = this.dropUtterance();
      const out = this.cut(utt);
      this.segStart = this.fedTotal;
      this.piece += 1;
      this.speakers?.cut(this.segStart);
      if (utt !== null) this.utt = this.openUtterance(utt.seg, utt.confirmed);
      return out;
    }
    const utt = this.utt;
    if (utt === null || this.rerunsOff || utt.stopped || this.chainJobs > 0 || this.segLen < utt.nextLen) return Promise.resolve([]);
    return this.rerun(utt);
  }

  /**
   * A client VAD edge. Offline: acts now; the promise resolves with an end mark's result, or the partial a confirm
   * releases. Streaming: queued in order.
   * `back` (offline `end` only): the turn detector cut a speech cap back at a pause this many 16 kHz samples before the
   * mark. The segment ends there and the audio after the cut opens the next one, whose start follows at once.
   */
  mark(event: string, back?: number): Promise<AsrEvent[]> {
    if (this.streaming) {
      this.audioQ!.put({ mark: event });
      return Promise.resolve([]);
    }
    if (event === 'start') {
      this.dropUtterance();                // a start without an end: the old segment is gone, so is its live text
      if (this.inSpeech) this.speakers?.cancel();
      this.piece = 0;
      this.confirmed = false;
      this.seg = [...this.ring];
      this.segLen = this.ringLen;
      this.segStart = Math.max(0, this.fedTotal - this.ringLen);
      const tail = this.ringTail;
      this.ring = [];
      this.ringLen = 0;
      this.ringTail = false;
      this.inSpeech = true;
      this.segNo += 1;
      this.speakers?.open(this.segNo, this.segStart);
      if (this.partials) this.utt = this.openUtterance(this.segNo, false, !tail);
    } else if (event === 'confirm') {
      this.confirmed = true;
      return Promise.resolve(this.confirm());
    } else if (event === 'end') {
      if (!this.inSpeech) return Promise.resolve([]);
      const utt = this.dropUtterance();
      this.inSpeech = false;
      const head = this.cutBackAt(utt, back);
      if (head < 0) {
        this.ring = [];                    // never re-seed with this utterance's tail
        this.ringLen = 0;
        this.ringTail = false;
        this.speakers?.end(this.segStart + this.segLen);
        return this.cut(utt);
      }
      // The audio after the cut becomes the pre-roll, so the next start opens the segment with it (startSample at the
      // cut). The head's result says its audio ended that much earlier, so its heard span ends at the cut.
      const [seg, tail] = splitAt(this.seg, head);
      this.seg = seg;
      this.segLen = head;
      this.ring = [tail];
      this.ringLen = tail.length;
      this.ringTail = true;
      this.speakers?.end(this.segStart + head);
      return this.cut(utt, Math.round((tail.length * 1000) / TARGET_RATE));
    } else if (event === 'cancel') {
      this.dropUtterance();
      if (this.inSpeech) this.speakers?.cancel();
      this.inSpeech = false;
      this.seg = [];
      this.segLen = 0;
      this.ring = [];
      this.ringLen = 0;
      this.ringTail = false;
    }
    return Promise.resolve([]);
  }

  /**
   * Where a cap's end mark cuts the open segment, `back` samples before its end; -1 to take it whole. `back` must be a
   * whole number of samples inside the segment, and with live text the settled text must have been heard by the cut:
   * settled text cannot be taken back, so the next segment must not hear it again.
   */
  private cutBackAt(utt: Utterance | null, back: number | undefined): number {
    if (back === undefined || !Number.isInteger(back) || back <= 0 || back >= this.segLen) return -1;
    const head = this.segLen - back;
    return utt !== null && Math.round(utt.commit.settledAt * TARGET_RATE) > head ? -1 : head;
  }

  /**
   * Takes the open segment now and queues its transcription behind any earlier one; at most one result. A segment
   * with live text (`utt`, already dropped) has its result start with the settled text exactly as it was shown; one
   * that sent a partial gets a result even when it ends empty (`text: ''`), so the client takes back what it showed.
   * `extraMs` is added to recognitionTimeMs: audio already sent after the segment's end (a cap cut back at a pause).
   * The run waits its turn on the model; recognitionTimeMs starts with that turn, not with a wait behind another
   * session's call. `queuedMs`, stated when not 0, is how long the segment waited from its cut to its run: the
   * client adds it to recognitionTimeMs to place when the segment was heard. One still waiting when its session
   * closes is dropped unrun.
   * `next`: another person's segment, opened by this cut with the audio after it. Settled words that were heard after
   * the cut go to it, except the sentences already sent to be translated.
   */
  private cut(utt: Utterance | null, extraMs = 0, next: Utterance | null = null): Promise<AsrEvent[]> {
    if (this.seg.length === 0) return Promise.resolve([]);
    const cutAt = engineSeams.now();
    const samples = concat(this.seg, this.segLen);
    const start = this.segStart;
    this.seg = [];
    this.segLen = 0;
    const entry = this.entry;
    const language = this.language;
    const style = this.styleOpts();
    const commit = utt?.commit ?? null;
    const place = this.labelled ? { seg: this.segNo, piece: this.piece } : {};
    return this.onChain(async (): Promise<AsrEvent[]> => {
      if (entry === null) return [];
      let queued = 0;
      const ran = await entry.lane(async (): Promise<[string, number] | null> => {
        // Its session closed while it waited: no one is left to hear it, and the other leg should not wait on it.
        if (this.entry !== entry) return null;
        const t0 = engineSeams.now();
        queued = Math.trunc(t0 - cutAt);
        const heard = (await entry.backend.transcribe(samples, language, style)).text;
        return [heard, engineSeams.now() - t0];
      });
      if (ran === null) return [];
      const [hypothesis, ms] = ran;
      const text = commit === null ? hypothesis
        : next !== null && (commit.seedOnly || Math.round(commit.settledAt * TARGET_RATE) > samples.length) ? this.handOver(utt!, hypothesis, next)
          : commit.final(hypothesis);
      // Nothing heard: nothing to say — unless live text went out for it, which the client must take back.
      if (!text && !utt?.lastSent) return [];
      return [{
        type: 'result', ...(utt !== null ? { rerun: this.rerunStats(utt) } : {}), text, startSample: Math.trunc(start),
        durationMs: Math.trunc((samples.length / TARGET_RATE) * 1000),
        recognitionTimeMs: Math.trunc(ms) + extraMs,
        ...(queued > 0 ? { queuedMs: queued } : {}), ...place,
      }];
    });
  }

  /** The final text of a segment cut at a change of speaker after more had settled; `next` is told what stays here. */
  private handOver(utt: Utterance, hypothesis: string, next: Utterance): string {
    const { text, carried, moved } = utt.commit.finalBefore(hypothesis, utt.sentTo);
    next.commit.seed(carried);
    this.movedWords += moved;
    return text;
  }

  /**
   * Another person took over at `sample` in the open segment: it ends there, and the audio after it goes on as the
   * segment's next piece, whose first re-run is due at once. False when nothing is open there to cut.
   */
  private splitAtSpeaker(sample: number): boolean {
    const at = sample - this.segStart;
    if (!this.inSpeech || !this.confirmed || at <= 0 || at >= this.segLen) return false;
    const utt = this.dropUtterance();
    const [head, tail] = splitAt(this.seg, at);
    const next = utt === null ? null : this.openUtterance(utt.seg, true, false);
    this.seg = head;
    this.segLen = at;
    const cut = this.cut(utt, Math.round((tail.length * 1000) / TARGET_RATE), next);
    this.seg = [tail];
    this.segLen = tail.length;
    this.segStart = sample;
    this.piece += 1;
    if (next !== null) next.nextLen = this.segLen;
    this.utt = next;
    this.onEvents?.(cut);
    return true;
  }

  /** The utterance's re-run stats; read once its last re-run is done (a final queues behind it on the chain). */
  private rerunStats(utt: Utterance): RerunStats {
    const sorted = [...utt.times].sort((a, b) => a - b);
    return {
      runs: utt.finished, aborted: utt.aborted, failed: utt.failed,
      p50Ms: sorted.length ? Math.trunc(sorted[Math.floor((sorted.length - 1) / 2)]) : null,
      maxMs: sorted.length ? Math.trunc(sorted[sorted.length - 1]) : null,
      intervalMs: [Math.round(utt.minDelta * 1000), Math.round(utt.maxDelta * 1000)],
      stopped: utt.stopped, off: this.rerunsOff,
    };
  }

  /** Queues a job on the serial chain, counted in `chainJobs` until it is done. */
  private onChain(run: () => Promise<AsrEvent[]>): Promise<AsrEvent[]> {
    this.chainJobs += 1;
    const job = this.transcriptions.then(run).finally(() => { this.chainJobs -= 1; });
    this.transcriptions = job.catch(() => {});
    return job;
  }

  // ── Live text (offline, partials on) ──

  /** Live text for a segment opening now: its first re-run once RERUN_FIRST_S of audio follows. */
  private openUtterance(seg: number, confirmed: boolean, strikes = true): Utterance {
    return {
      seg, commit: new Commit(), confirmed, nextLen: this.segLen + Math.round(RERUN_FIRST_S * TARGET_RATE),
      delta: RERUN_FIRST_S, runs: 0, stopped: false, strikes,
      finished: 0, aborted: 0, failed: 0, times: [], minDelta: RERUN_FIRST_S, maxDelta: RERUN_FIRST_S, controller: null,
      pending: null, pendingAt: 0, lastSent: null, sentences: this.labelled && !this.textOnly ? createSourceCutter() : null, sentTo: 0,
    };
  }

  /** Ends the open segment's live text, aborting its running re-run first; returns it (its commit shapes the final). */
  private dropUtterance(): Utterance | null {
    const utt = this.utt;
    utt?.controller?.abort();
    this.utt = null;
    return utt;
  }

  /** The turn detector says the open segment counts: its partials go out from now on, the latest withheld one at once. */
  private confirm(): AsrEvent[] {
    const utt = this.utt;
    if (utt === null || utt.confirmed) return [];
    utt.confirmed = true;
    const withheld = utt.pending;
    utt.pending = null;
    if (withheld === null) return [];
    // recognitionTimeMs is how long before sending its audio ended, so the time it waited here counts too.
    const pending = { ...withheld, recognitionTimeMs: withheld.recognitionTimeMs + Math.trunc(engineSeams.now() - utt.pendingAt) };
    return [this.sent(utt, pending)];
  }

  /**
   * Re-runs the recognizer on the open segment so far (pre-roll included). It starts only on an empty chain, so a
   * final waits for at most this run, which an end, cancel, backstop or close aborts first. An aborted or thrown run
   * sends nothing; its outcome is used only while its utterance is still the open one, in the same session.
   * The run waits its turn on the model, and its time (the stop rule's, a strike's) starts with that turn: a wait
   * behind another session's call does not make this device look slow. Aborted by the time its turn comes, it never
   * reaches the model and took no time.
   */
  private rerun(utt: Utterance): Promise<AsrEvent[]> {
    const samples = concat(this.seg, this.segLen);
    const entry = this.entry;
    const language = this.language;
    const style = this.styleOpts();
    const gen = this.gen;
    const controller = new AbortController();
    utt.controller = controller;
    return this.onChain(async (): Promise<AsrEvent[]> => {
      if (entry === null) return [];
      const [hypothesis, ms] = await entry.lane(async (): Promise<[string | null, number]> => {
        if (controller.signal.aborted) return [null, 0];
        const t0 = engineSeams.now();
        let heard: string | null = null;
        try {
          heard = (await entry.backend.transcribe(samples, language, { ...style, signal: controller.signal })).text;
        } catch (e) {
          if (!controller.signal.aborted) engineSeams.log('warn', `[engine] ASR re-run failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        return [heard, engineSeams.now() - t0];
      });
      if (controller.signal.aborted) utt.aborted += 1;
      else if (hypothesis === null) utt.failed += 1;
      else {
        utt.finished += 1;
        utt.times.push(ms);
      }
      if (utt.controller === controller) utt.controller = null;
      if (this.utt !== utt || !this.inSpeech || this.gen !== gen) {
        // Cut short or stale: nothing is sent. An abort only ends a run sooner, so an utterance's first re-run (same
        // session) already over RERUN_STOP_S still shows the device is too slow: a strike. An aborted run that was
        // still fast measured nothing.
        if (this.gen === gen && utt.runs === 0) {
          if (ms / 1000 > RERUN_STOP_S) { if (utt.strikes) this.strike(); }
          else if (!controller.signal.aborted) this.slowFirstRuns = 0;
        }
        return [];
      }
      return this.rerunDone(utt, samples.length, hypothesis, ms);
    });
  }

  /** An utterance's first re-run was too slow; the third in a row turns re-runs off for the session. */
  private strike(): void {
    this.slowFirstRuns += 1;
    if (this.slowFirstRuns >= RERUN_OFF_STRIKES) this.rerunsOff = true;
  }

  /**
   * A re-run's outcome (null: it threw): when the next one is due, then the partial, sent or withheld. A run that threw
   * counts its wall time for the stop rule as a finished one does, and sends nothing; it keeps a withheld partial,
   * which a finished run with no text drops.
   */
  private rerunDone(utt: Utterance, windowLen: number, hypothesis: string | null, ms: number): AsrEvent[] {
    const r = ms / 1000;
    utt.runs += 1;
    if (r > RERUN_STOP_S) {
      utt.stopped = true;
      if (utt.runs === 1 && utt.strikes) this.strike();   // even the shortest window is too slow on this device
    } else {
      if (utt.runs === 1) this.slowFirstRuns = 0;
      if (hypothesis !== null) {              // a failed run leaves Δ as it was: try again Δ later
        utt.delta = Math.min(RERUN_MAX_S, Math.max(RERUN_MIN_S, 4 * r));
        utt.minDelta = Math.min(utt.minDelta, utt.delta);
        utt.maxDelta = Math.max(utt.maxDelta, utt.delta);
      }
      utt.nextLen = windowLen + Math.round(utt.delta * TARGET_RATE);
    }
    if (hypothesis === null) return [];       // failed: degrade nothing
    const { settled, tentative } = utt.commit.push(hypothesis, windowLen / TARGET_RATE);
    const text = settled + tentative;
    if (!text) {
      if (!utt.confirmed) utt.pending = null;   // the model now hears nothing: confirm has no older text to send
      return [];
    }
    if (utt.lastSent?.text === text && utt.lastSent.stableLen === settled.length) return [];
    const partial: PartialEvent = {
      type: 'partial', text, stableLen: settled.length,
      durationMs: Math.trunc((windowLen / TARGET_RATE) * 1000), recognitionTimeMs: Math.trunc(ms), seg: utt.seg,
      ...(this.labelled ? { piece: this.piece } : {}),
    };
    if (!utt.confirmed) {
      utt.pending = partial;
      utt.pendingAt = engineSeams.now();
      return [];
    }
    return [this.sent(utt, partial)];
  }

  /** A partial on its way out. */
  private sent(utt: Utterance, partial: PartialEvent): PartialEvent {
    utt.lastSent = partial;
    for (const { span } of utt.sentences?.feed({ text: partial.text, stableLen: partial.stableLen, closed: false }) ?? []) utt.sentTo = span[1];
    return partial;
  }

  /** Ends an open segment; resolves once every queued transcription is done, with the last cut's result. */
  async flush(): Promise<AsrEvent[]> {
    if (this.inSpeech) return this.mark('end');
    await this.transcriptions;
    return [];
  }

  // ── Streaming (STREAMING backends only) ──

  isStreaming(): boolean {
    return Boolean(this.backend?.STREAMING);
  }

  /**
   * A streaming session: the model comes from the pool like an offline one (several streams share one load, each with
   * its own state), and this session opens its own stream on it, answering once the stream holds its session; a
   * stream the library refuses fails the init and lets go of the model. Milliseconds this init spent, near 0 on a model
   * already loaded whose stream takes a session at once.
   */
  async initStreaming(
    modelId: string | null = null, language = '', sampleRate = SRC_RATE, device = 'auto', pin: string | null = null,
    transcriptStyle: TranscriptStyle | null = null,
  ): Promise<number> {
    const t0 = engineSeams.now();
    this.gen += 1;
    await this.close({ waitUnload: false });             // as in init: waiting for the unload could wait on itself
    this.srcRate = Math.trunc(Number(sampleRate));
    this.inSpeech = false;
    this.language = language || null;
    this.transcriptStyle = transcriptStyle;
    const id = modelId || 'voxtral-mini-4b-realtime';
    this.entry = await this.take(id, device || 'auto', pin, async (plans, key) => {
      const [backend, plan, notice, mem] = await engineSeams.loadMeasured(plans, key);
      const resolved: Record<string, unknown> = { backend: plan.backend, device: plan.device, computeType: plan.computeType };
      if (mem !== null) resolved.memoryBytes = mem;
      if (notice) resolved.fallbackReason = notice;
      return { backend: backend as AsrBackendLike, resolved };
    });
    this.resolved = this.entry.resolved;
    // Always-stream: one long-lived stream. It holds its session before the init answers: a further stream on a shared
    // model allocates one, so the next queued load measures its memory after it, and an allocation that fails fails
    // this init — not, silently, the session's first frame.
    let stream: AsrStreamLike;
    try {
      stream = await this.inLane(async () => {
        const opening = this.openStream();
        try {
          await opening.opened?.();
        } catch (e) {
          try {
            opening.abort();
          } catch {
            // closed either way
          }
          throw e;
        }
        return opening;
      });
    } catch (e) {
      await this.close({ waitUnload: false });         // as above: inside the load queue
      throw new Error(`could not open a recognition stream on ${id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.audioQ = new AudioQueue();
    this.streaming = true;               // only once the queue exists
    this.closing = false;
    this.mode = 'always_stream';
    this.stream = stream;
    this.preroll = [];
    this.prerollLen = 0;
    this.pending = '';
    this.partialAcc = [];
    this.uttStartSample = 0;
    this.sampleCursor = 0;
    this.uttFed = 0;
    this.speechSamples = 0;
    this.deadStreams = 0;
    this.deadSaid = false;
    this.stop = false;
    return Math.trunc(engineSeams.now() - t0);
  }

  /**
   * Every stream (re)open forwards the user's source language and transcript style: init, endpoint reopen, salvage.
   * The stream is this session's own on the shared model; opening it returns at once (see {@link inLane}).
   */
  openStream(): AsrStreamLike {
    return this.transcriptStyle === null
      ? this.backend!.openStream!(this.language)
      : this.backend!.openStream!(this.language, { transcriptStyle: this.transcriptStyle });
  }

  /** The transcript style as run options: undefined when the model's default is asked for. */
  private styleOpts(): { transcriptStyle: TranscriptStyle } | undefined {
    return this.transcriptStyle === null ? undefined : { transcriptStyle: this.transcriptStyle };
  }

  private prerollPush(samples: Float32Array): void {
    this.preroll.push(samples);
    this.prerollLen += samples.length;
    while (this.preroll.length > 1 && this.prerollLen - this.preroll[0].length >= PREROLL_SAMPLES) this.prerollLen -= this.preroll.shift()!.length;
  }

  private prerollTake(): Float32Array | null {
    if (this.preroll.length === 0) return null;
    const out = concat(this.preroll, this.prerollLen);
    this.preroll = [];
    this.prerollLen = 0;
    return out;
  }

  /** Hands raw audio to the streaming loop; nothing to send now (the loop pushes its own events). */
  feedStream(bytes: Uint8Array | null): AsrEvent[] {
    this.audioQ!.put(bytes);
    return [];
  }

  /** The streaming loop: drains the queue in order, owns the stream's lifecycle, pushes partials and results. */
  runStream(send: Send): Promise<void> {
    const run = this.runLoop(this.audioQ!, send);
    this.loop = run.catch(() => {});
    return run;
  }

  private async runLoop(queue: AudioQueue, send: Send): Promise<void> {
    while (!this.stop) {
      const data = await queue.get();
      if (data === null) break;
      try {
        await this.dispatch(send, data);
      } catch (e) {
        // One bad item must not end the session's transcription.
        engineSeams.log('error', `[engine] ASR stream: ${e instanceof Error ? e.message : String(e)}`);
        await send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    }
    // The end of the input (not a close, and only for the stream this loop drove): flush what the stream holds.
    if (this.closing || queue !== this.audioQ) return;
    if (this.mode === 'always_stream') {
      const stream = this.stream;
      if (stream !== null && this.speechSamples > 0) {
        let final = '';
        try {
          final = await this.inLane(() => stream.end());
        } catch (e) {
          final = '';
          await send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
        }
        this.stream = null;
        if (final.trim()) await send(this.resultEvent(final));
      }
    } else if (this.stream !== null) {
      await this.finalize(send);
    }
  }

  /** One queued item: a mark goes to the mode's mark handler, audio to the mode's drive. */
  async dispatch(send: Send, data: Uint8Array | { mark: string }): Promise<void> {
    if (isMark(data)) {
      if (this.mode === 'always_stream') await this.markAlways(send, data.mark);
      else await this.markUtterance(send, data.mark);
      return;
    }
    if (this.mode === 'always_stream') await this.driveAlways(send, data);
    else await this.driveUtterance(send, data);
  }

  /**
   * Always-stream: start/cancel toggle speech; end cuts once the stream has seen speech. A start after giving up on
   * streams that kept dying opens one again.
   */
  async markAlways(send: Send, ev: string): Promise<void> {
    if (ev === 'start') {
      this.inSpeech = true;
      if (this.stream === null && this.deadStreams >= DEAD_STREAMS_MAX) await this.reopenAfterDeaths(send);
    } else if (ev === 'cancel') {
      this.inSpeech = false;
      this.speechSamples = 0;            // a cancelled stretch feeds neither the run-on cap nor the closing flush
    } else if (ev === 'end') {
      this.inSpeech = false;
      if (this.stream !== null && this.speechSamples > 0) await this.endAndReopen(send);
    }
  }

  /** Gated mode: marks open and close the session; a faster-than-realtime utterance returns to always-stream. */
  async markUtterance(send: Send, ev: string): Promise<void> {
    if (ev === 'start') {
      if (this.stream !== null) {        // a stale stream from any source
        try {
          this.stream.abort();
        } catch {
          // discarded either way
        }
        this.stream = null;
        this.partialAcc = [];
      }
      this.uttStartSample = Math.max(0, this.sampleCursor - this.prerollLen);
      const stream = this.openStream();
      this.stream = stream;
      const pre = this.prerollTake();
      if (pre !== null) await this.inLane(() => stream.feed(pre));
      this.inSpeech = true;
      this.uttFed = 0;
      return;
    }
    if (ev === 'cancel') {
      if (this.stream !== null) {
        try {
          this.stream.abort();
        } catch {
          // discarded either way
        }
        this.stream = null;
        this.partialAcc = [];
      }
      this.inSpeech = false;
      this.preroll = [];
      this.prerollLen = 0;
      return;
    }
    if (ev === 'end') {
      this.inSpeech = false;
      if (this.stream === null) return;
      const [durMs, recMs] = await this.finalize(send);
      this.preroll = [];
      this.prerollLen = 0;
      if (recMs < durMs) {
        engineSeams.log('info', '[engine] streaming caught up — back to always-stream mode');
        this.mode = 'always_stream';
        this.pending = '';
        this.speechSamples = 0;
        this.stream = this.openStream();
      }
    }
  }

  /** Gated audio: feeds the open stream in speech, keeps the pre-roll warm out of it; 20 s backstop cuts in place. */
  async driveUtterance(send: Send, bytes: Uint8Array): Promise<void> {
    const samples = downsampleInt16ToF32_16k(bytes, this.srcRate);
    const stream = this.stream;
    if (this.inSpeech && stream !== null) {
      await this.inLane(() => stream.feed(samples));
      this.uttFed += samples.length;
      const deltas = stream.drain();
      if (deltas.length > 0) {
        this.partialAcc.push(...deltas);
        await send({ type: 'partial', text: this.partialAcc.join('') });
      }
      if (this.uttFed >= 20 * TARGET_RATE) {          // lost end mark: cut, keep going
        await this.finalize(send);
        this.uttStartSample = this.sampleCursor;      // the next segment starts after the finalized part
        this.stream = this.openStream();
        this.uttFed = 0;
      }
    } else {
      this.prerollPush(samples);
    }
    this.sampleCursor += samples.length;
  }

  /**
   * Ends the stream and sends its result; [durMs, recMs] tell the gated mode whether it keeps up. recMs starts with the
   * end's turn on the model, so a wait behind another session's call does not send this one back to the gated mode.
   */
  async finalize(send: Send): Promise<[number, number]> {
    const stream = this.stream!;
    const [final, recMs] = await this.inLane(async (): Promise<[string, number]> => {
      const t0 = engineSeams.now();
      const text = await stream.end();
      return [text, Math.trunc(engineSeams.now() - t0)];
    });
    const durMs = Math.trunc(((this.sampleCursor - this.uttStartSample) / TARGET_RATE) * 1000);
    if (final.trim()) {
      await send({ type: 'result', text: final.trim(), startSample: Math.trunc(this.uttStartSample), durationMs: durMs, recognitionTimeMs: recMs });
    }
    this.stream = null;
    this.partialAcc = [];
    return [durMs, recMs];
  }

  /** Test seam: dispatches exactly the items queued now, once. */
  async driveOnce(send: Send): Promise<void> {
    while (!this.audioQ!.empty()) {
      const data = this.audioQ!.getNowait();
      if (data === undefined || data === null) continue;
      await this.dispatch(send, data);
    }
  }

  /** A result envelope; startSample and durationMs are approximate in always-stream. */
  resultEvent(text: string): AsrEvent {
    return { type: 'result', text: text.trim(), startSample: Math.trunc(this.uttStartSample), durationMs: Math.trunc((this.sampleCursor / TARGET_RATE) * 1000), recognitionTimeMs: 0 };
  }

  /** Pause cut: end the stream for its complete held tail, send it, open a fresh one. */
  async endAndReopen(send: Send): Promise<void> {
    const stream = this.stream!;
    let final = '';
    try {
      final = await this.inLane(() => stream.end());
    } catch (e) {
      final = '';                                     // end() failed: drop this final, still recover — and say so
      await send({ type: 'error', message: e instanceof Error ? e.message : String(e) });
    }
    if (final.trim()) {
      this.spoke();
      await send(this.resultEvent(final));
    }
    this.stream = this.openStream();
    this.pending = '';
    this.speechSamples = 0;
  }

  /** A stream said something: the streams that died before it no longer count. */
  private spoke(): void {
    this.deadStreams = 0;
    this.deadSaid = false;
  }

  /**
   * A stream that died under always-stream: what it said is sent as a result and another opens — unless it said
   * nothing and is the DEAD_STREAMS_MAX-th such in a row: then the connection is told once, and none opens until the
   * next start mark.
   */
  private async salvage(send: Send, stream: AsrStreamLike): Promise<void> {
    const said = this.pending.trim() !== '';
    if (said) await send(this.resultEvent(this.pending));
    try {
      stream.abort();
    } catch {
      // discarded either way
    }
    this.stream = null;
    this.pending = '';
    this.speechSamples = 0;
    if (!said) this.deadStreams += 1;
    if (this.deadStreams < DEAD_STREAMS_MAX) {
      this.stream = this.openStream();
      return;
    }
    if (this.deadSaid) return;
    this.deadSaid = true;
    const cause = stream.error === undefined || stream.error === null
      ? 'no cause given'
      : stream.error instanceof Error ? stream.error.message : String(stream.error);
    engineSeams.log('warn', `[engine] ASR stream: ${this.deadStreams} streams in a row stopped before any text (${cause}); none opens until the next start mark`);
    await send({ type: 'error', message: `the recognition stream keeps stopping (${cause}); it opens again at the next speech start` });
  }

  /**
   * The start mark after giving up on dying streams: one opens again, and hears the onset it missed (the pre-roll).
   * The onset counts as speech heard, so an end mark with no frame after it still cuts what it said.
   */
  private async reopenAfterDeaths(send: Send): Promise<void> {
    const stream = this.openStream();
    this.stream = stream;
    const pre = this.prerollTake();
    if (pre !== null) await this.inLane(() => stream.feed(pre));
    if (stream.aborted) await this.salvage(send, stream);
    else if (pre !== null) this.speechSamples += pre.length;
  }

  /**
   * Always-stream audio: every buffer is fed. The client's end mark owns the endpoint; this tracks speech for that,
   * forces a cut at the 20 s run-on cap, salvages a stream that died (see {@link salvage}), and degrades to
   * per-utterance when more than 3 s of audio is backed up in the queue (a model that cannot keep up).
   */
  async driveAlways(send: Send, bytes: Uint8Array): Promise<void> {
    const samples = downsampleInt16ToF32_16k(bytes, this.srcRate);
    this.sampleCursor += samples.length;
    this.prerollPush(samples);                        // the rolling onset copy a degrade (or a reopen at start) replays
    const stream = this.stream;
    if (stream === null) return;                      // given up on dying streams until the next start mark
    await this.inLane(() => stream.feed(samples));
    const hadSpeech = this.inSpeech;
    if (hadSpeech) this.speechSamples += samples.length;
    const deltas = stream.drain();
    if (deltas.length > 0) {
      this.spoke();
      this.pending += deltas.join('');
      await send({ type: 'partial', text: this.pending.trim() });
    }
    if (stream.aborted) {                             // the stream died: salvage what it said, reopen
      await this.salvage(send, stream);
      return;
    }
    if (this.speechSamples >= 20 * TARGET_RATE && this.speechSamples > 0) {
      await this.endAndReopen(send);
      return;
    }
    // Backpressure: un-processed audio waiting in the queue (silence drains at once, so it never builds).
    const lag = (this.audioQ?.size() ?? 0) * (samples.length / TARGET_RATE);
    if (this.mode === 'always_stream' && lag > 3.0) {
      engineSeams.log('warn', `[engine] streaming has ${lag.toFixed(1)}s of audio backed up — degrading to client-gated mode`);
      if (this.pending.trim()) await send(this.resultEvent(this.pending));
      try {
        stream.abort();
      } catch {
        // discarded either way
      }
      this.stream = null;
      this.mode = 'per_utterance';
      this.pending = '';
      if (hadSpeech) {
        // Mid-utterance: no new start mark will come, so continue the utterance gated, replaying the ring.
        this.uttStartSample = Math.max(0, this.sampleCursor - this.prerollLen);
        this.partialAcc = [];
        this.uttFed = 0;
        const gated = this.openStream();
        this.stream = gated;
        const pre = this.prerollTake();
        if (pre !== null) await this.inLane(() => gated.feed(pre));
      }
    }
  }

  /** Does the model resolve to a streaming backend? Reads the top plan's backend class flag, loading nothing. */
  async resolvesToStreaming(modelId: string | null, device: string | null, pin: string | null = null): Promise<boolean> {
    let plans: Plan[];
    try {
      plans = await engineSeams.resolve(modelId || 'sense-voice', device || 'auto', pin);
    } catch {
      return false;
    }
    if (plans.length === 0) return false;
    try {
      return Boolean((engineSeams.makeBackend(plans[0].backend) as { STREAMING?: boolean }).STREAMING);
    } catch {
      return false;
    }
  }
}
