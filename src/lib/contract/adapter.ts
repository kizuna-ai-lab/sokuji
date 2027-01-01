/**
 * L0 — what an adapter receives and what it emits. Types only.
 *
 * An adapter talks to one provider for one leg and emits content: text
 * between provider boundaries (segments), audio with the stretch of text it
 * speaks (range), and lifecycle. Identity, time, ordering, cutting and logging
 * vocabulary are not its business (spec: "L0 — the client contract").
 */
import type { LegName } from '../conversation/types';
import type { ClientDiagnosticCode } from '../diagnostics/clientDiagnostics';
import type { RunStage } from '../lineup/types';
import type { Clock } from './clock';
import type { DropInfo, ReconnectedInfo, GiveUp } from './reconnect';

/** Audio crosses the contract at this rate, mono, Int16, in both directions. */
export const SAMPLE_RATE = 24000;

export type Lang = string;
export type Side = 'source' | 'translation';
/** An adapter-local counter naming a segment; never reused within one session. */
export type Ref = number;
/** UTF-16 code-unit offsets into a segment's text: [start, end). */
export type TextRange = [number, number];
export interface SegmentTiming { startMs: number; endMs: number }
/** `text[at, at + len)` was heard from `startAt` to `endAt`, on the run's clock (the clock `openedAt` is on). */
export interface HeardPiece { at: number; len: number; startAt: number; endAt: number }
/** When a segment's words were heard. `stableLen`: the first `stableLen` characters of the text will not change any more. */
export interface Heard { pieces: readonly HeardPiece[]; stableLen: number }

export interface SessionContext {
  direction: { source: Lang; target: Lang };
  /** Produce translated audio at all. */
  speech: boolean;
  /** Always 'auto' on the participant leg. */
  turns: 'auto' | 'manual';
}

/** Asks a punctuation model for `text` with marks. Null: no answer. */
export type Punctuator = (lang: string, text: string) => Promise<string | null>;

export type FrameReason = 'first' | 'changed' | 'keepalive';
/** One chosen capture area, as the Qwen adapter consumes it (spec 2026-10-22 §4): a leaf the capture layer implements. */
export interface FrameSource {
  /** For the chip and the Logs; never a frame. */
  name: string;
  kind: 'window' | 'screen' | 'tab';
  /**
   * Frames as they come, at most one a second; the loss of the source; its return.
   * A subscriber that joins while a frame is in hand gets it at once, reason 'first'.
   * Returns the unsubscribe.
   */
  subscribe(onFrame: (jpeg: Uint8Array, reason: FrameReason) => void, onLost: () => void, onBack: () => void): () => void;
}

/**
 * Every adapter takes the runner's pcm through `appendAudio`: none sends a
 * native track since Palabra's port over WebSocket, so the request carries
 * none (Stage 2 Palabra, ruling 16).
 */
export interface StartRequest<C, K> {
  context: SessionContext;
  config: C;
  credentials: K;
  /** Every timer the adapter runs reads this clock; tests pass a virtual one. */
  clock: Clock;
  /** Aborted when the run is cancelled; an adapter still opening rejects and opens nothing. */
  signal: AbortSignal;
  /** The runner's punctuation model, for an adapter that cuts its own translation jobs (LocalInference). Absent: none is installed. */
  punctuate?: Punctuator;
  /** The chosen capture area, for the Qwen adapter; absent: no screen context, and no adapter declares video. */
  frames?: FrameSource;
  /** Engine-side speed-up, for a voice whose stream speed is fixed for its life (Soniox). Absent: every stream opens at the user's speed. */
  pacing?: EnginePacing;
}

/** Engine-side speed-up, asked when a voice opens a stream whose speed is fixed for its life (Soniox, design §6.5). */
export interface EnginePacing {
  /** The speed to open with: `speed` (the user's) × the engine factor for this ref, within [min, max]; the applied factor is recorded for the ref's clips. */
  speedFor(o: { voice: LegName; leg: LegName; ref: Ref; speed: number; min: number; max: number }): number;
}

export interface AdapterSession {
  appendAudio(pcm: Int16Array): void;
  appendText(text: string): void;
  /** Manual turns only: key pressed / released with speech / released without. */
  beginTurn(): void;
  endTurn(): void;
  cancelTurn(): void;
  /**
   * Translated speech switched mid-session, for a session started with
   * `context.speech` (#595). Off: nothing more is synthesized and what is in
   * flight is dropped, unheard; on: speech resumes at the next sentence. An
   * adapter whose model speaks as it translates leaves it out: the playback
   * still falls silent.
   */
  setSpeech?(on: boolean): void;
  /**
   * The network came back (the page's `online` event): a reconnect waiting out
   * its backoff may try now. Absent: the adapter does not reconnect, or does not wait.
   */
  networkRestored?(): void;
  /**
   * Soniox agent text (spec 2026-11-05): text this app's own voice is about to play where the microphone can
   * hear it, sent on this session's STT socket; `endOfSegment` closes that voice's turn. Returns whether it was
   * sent: never while the socket is down or once stopped, never on a socket not opened for it. Absent: none taken.
   */
  agentText?(text: string, endOfSegment: boolean): boolean;
  /**
   * Closes its socket (or ends its pipeline) before its first `await`: on
   * `pagehide` the runner calls `stop()` without awaiting it, and only what
   * ran synchronously is sure to happen.
   */
  stop(): Promise<void>;
  /**
   * What the started session actually used, for telemetry. `shared`: true when this session's legs share one
   * provider connection (shared Both, face-to-face), so a reconnect event arrives once per leg for one connection.
   * `region`: the region it dialled, from a provider that runs in more than one (Soniox, Qwen); the reconnect
   * events carry it.
   */
  readonly info: { transport?: string; shared?: boolean; region?: string };
}

/**
 * Which stage of the plan a lifecycle event came from (`failed`, `degraded`, `loading`, `frame`), said by the
 * composite adapter over a plan whose transcription and translation are separate units; no unit states it.
 * Absent: the event is the session's as a whole, and whoever reads it files it under the unit that transcribes.
 */
export interface FromStage { runStage?: RunStage }

/** One protocol frame an adapter reported (spec D8): what the Logs panel lists. Never audio, never a credential. */
export interface AdapterFrame extends FromStage {
  direction: 'in' | 'out';
  type: string;
  payload?: unknown;
}

/**
 * When one piece of a row's text was given to a voice the client itself asks, and when its sound came. Times and
 * ranges only. Said once per piece, when it ends; the sound itself went out as `audio`.
 */
export interface SpeechPiece {
  ref: Ref;
  /** The characters it speaks, as `audio.range`. Absent: which is unknown. */
  range?: TextRange;
  /** As `audio.voice`: the leg whose voice read it, when it is not this leg's. */
  voice?: LegName;
  /** Run clock ms, like the three below: the piece's first text was handed to the voice. */
  receivedAt: number;
  /** The engine was free to take it: later than `receivedAt` when the piece before it was still being made. */
  freeAt: number;
  /** The engine was told the piece is complete; later than `firstAudioAt` for one that speaks before it is told. */
  completeAt: number;
  /** Its first sound arrived. Absent: none did. */
  firstAudioAt?: number;
}

export interface AdapterEvents {
  /** `person`: who said it, an adapter-scoped label (diarization), the same on a source and its translation. Absent: the adapter cannot tell. */
  segmentOpened(e: { ref: Ref; side: Side; origin?: string; person?: string }): void;
  /** Always the whole text; a snapshot, never a delta. A defined `person` replaces the segment's. */
  /** `heard`: when its words were heard, if the adapter knows; a defined one replaces the segment's. */
  /** Taking a source segment back (a cancelled press): send `text: ''` with `heard: { pieces: [], stableLen: 0 }`, then close it. History drops the sentences already cut from it and the segment's own row; a segment emptied by Clear has no `heard`, so it is told apart. */
  /** `stableLen`: on a translation segment, the first `stableLen` characters of `text` will not change. Absent: nothing is known to be stable until the segment closes. */
  /** `polishing`: a translation whose words are being polished (`optimizeSpeech`); said of an open segment only, `false` ends it. */
  /** `polishedFrom`: on a polished translation, the text it had before polish rewrote it; a defined one replaces the segment's. */
  segmentText(e: {
    ref: Ref; text: string; timing?: SegmentTiming; language?: string; person?: string; heard?: Heard; stableLen?: number;
    polishing?: boolean; polishedFrom?: string;
  }): void;
  segmentClosed(e: { ref: Ref; origin?: string }): void;
  /**
   * Translation text that arrived after its segment closed. An adapter may also send it as the closed segment's
   * text. A voice that reads this leg reads it, then ends the row's utterance. `span`: where it sits after the
   * segment's text. Absent: none is sent.
   */
  lateSpeech?(e: { ref: Ref; text: string; span: TextRange; language: string }): void;
  /** `ref` absent: attributable to no segment (plays, pairs with nothing).
   *  `range` absent: this segment's audio, which characters unknown.
   *  `voice`: the leg whose voice reads this audio and whose ear plays it, when it is not this leg's — a
   *  translation into the other leg's language, read by that leg (Soniox face-to-face). The segment, its
   *  ranges and its replay stay on this leg. Absent: this leg's own voice.
   *  `speed`: the speed the engine spoke this audio at, ratio. Absent: 1.
   *  `tailOf`: with no `ref`, the closed segment this audio is the end of, when the adapter knows it. The clip is
   *  still no row's; review before speaking gives it that sentence's Send or Skip. */
  audio(e: { pcm: Int16Array; ref?: Ref; range?: TextRange; voice?: LegName; speed?: number; tailOf?: Ref }): void;
  /**
   * Sets the ranges of speech this adapter already emitted for `ref`
   * (Stage 2 Soniox, ruling 2): `index` is the entry's place among this
   * ref's `audio` events, 0 first. Measured, like `audio.range`, against
   * the text the adapter last sent for `ref`. The entries must exist, each
   * range must lie within that text, and a ref's ranged entries must ascend
   * without overlapping. The segment may already be closed.
   */
  speechRanges(e: { ref: Ref; ranges: ReadonlyArray<{ index: number; range: TextRange }> }): void;
  /** One piece a voice was asked for has ended (`SpeechPiece`). For the trace alone. Absent: the receiver takes none. */
  speechPiece?(e: SpeechPiece): void;
  closed(e: { reason: string }): void;
  /** `attempt`/`drop` absent: an adapter that reconnects on its own and has nothing to report. */
  reconnecting(e?: { attempt: number; drop?: DropInfo }): void;
  reconnected(e?: ReconnectedInfo): void;
  /**
   * The session is broken. Nothing follows. `giveUp`: the reconnect policy's verdict, when it was a reconnect that
   * ended. `params`: the values the notice's words name, and the provider an account notice is about (the run names
   * the provider of a stage whose key was refused); L1 records them on the notice, as a give-up's.
   */
  failed(e: { message: string; code?: string; cause?: unknown; drop?: DropInfo; giveUp?: Omit<GiveUp, 'code' | 'message'>; params?: Record<string, string | number> } & FromStage): void;
  /**
   * Running, degraded. `reason`: a short machine-readable token for
   * analytics only (`tts_408`, `tts_connect_failed`) — never user text,
   * never the cause; absent, the runner's `api_error` reads `code`
   * (Stage 2 Kizuna Soniox, ruling 8). `params`: the values the notice's
   * words name (`{{target}}`), which L1 records on the notice.
   */
  degraded(e: { code: ClientDiagnosticCode; message: string; cause?: unknown; reason?: string; params?: Record<string, string | number> } & FromStage): void;
  /** `stage`: what is loading, in the adapter's own words; not a stage of the plan (that is `runStage`). */
  loading(e: { stage: string; done: number; total: number } & FromStage): void;
  busy(e: boolean): void;
  /** Wire traffic for the Logs panel. Never audio, never a credential. */
  frame(e: AdapterFrame): void;
}

/** The events every receiver takes: every member but `lateSpeech`, which only a reader of speech takes. */
export type AdapterEventKind = Exclude<keyof AdapterEvents, 'lateSpeech'>;

export interface Adapter<C, K> {
  start(request: StartRequest<C, K>, events: AdapterEvents): Promise<AdapterSession>;
}

/**
 * A start that failed for a reason the user can be told in words: `code` is a
 * notice code. `cause` is the underlying failure, for the console — set here,
 * not passed to `super`: this project's lib (ES2020) has no `Error` options.
 */
export class AdapterStartError extends Error {
  readonly cause?: unknown;

  constructor(message: string, readonly code: string, readonly params?: Record<string, string | number>, options?: { cause?: unknown }) {
    super(message);
    this.cause = options?.cause;
  }
}

/**
 * A `startBoth` that failed on one leg says which (D22): the runner's
 * notice names it. `cause` is that leg's own failure — an
 * `AdapterStartError` keeps its code — and the message is the cause's.
 * Set here, not passed to `super`: this project's lib (ES2020) has no
 * `Error` options.
 */
export class LegStartError extends Error {
  readonly cause: unknown;

  constructor(readonly leg: LegName, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.cause = cause;
  }
}
