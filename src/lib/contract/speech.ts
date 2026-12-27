/**
 * The speech contract: what a unit that occupies only `speech` receives and
 * what it emits. Types only.
 *
 * A speech session reads text it is handed, one stretch of a row's
 * translation at a time, and emits audio with the characters it speaks.
 * Which text is spoken, by which leg's voice, and where the audio goes are
 * the caller's business.
 */
import type { LegName } from '../conversation/types';
import type { ClientDiagnosticCode } from '../diagnostics/clientDiagnostics';
import type { AdapterFrame, EnginePacing, Ref, SessionContext, TextRange } from './adapter';
import type { Clock } from './clock';

export interface SpeechStartRequest<C, K> {
  leg: LegName;
  /** The leg's direction; `speech` is true. */
  context: SessionContext;
  config: C;
  credentials: K;
  clock: Clock;
  signal: AbortSignal;
  /** One counter of audio entries per row, shared by every voice that reads the row (spec §7.2). */
  counts: Map<Ref, number>;
  /** Engine-side speed-up, for a voice whose stream speed is fixed for its life; absent: the user's speed. */
  pacing?: EnginePacing;
}

export interface SpeechEvents {
  /**
   * `home`: the leg whose row this audio belongs to, when it is not this voice's leg.
   * `speed`: the speed the engine spoke this audio at, ratio. Absent: 1.
   */
  audio(e: { pcm: Int16Array; ref: Ref; range?: TextRange; home?: LegName; speed?: number }): void;
  speechRanges(e: { ref: Ref; ranges: ReadonlyArray<{ index: number; range: TextRange }>; home?: LegName }): void;
  /** Synthesis of `ref`'s utterance finished (all its clips already emitted, or none will come); never called after `close()`. */
  speechEnded?(e: { ref: Ref; home?: LegName }): void;
  /**
   * Speech is degraded or gone; the session goes on. `ref`: the row ref of a single lost TTS segment
   * (`tts_segment_lost`), when known. `terminal`: this voice's synthesis has permanently stopped and later
   * `speak` calls produce no speech (as opposed to recoverable per-segment degradation). `lostRefs`: on a
   * recoverable `tts_stopped` (a socket drop that reconnects on the next `speak`), the refs whose speech was lost.
   */
  degraded(e: { code: ClientDiagnosticCode; message: string; cause?: unknown; reason?: string; params?: Record<string, string | number>; ref?: Ref; terminal?: boolean; lostRefs?: Ref[] }): void;
  frame(e: AdapterFrame): void;
}

export interface SpeechSession {
  /** Never rejects: a voice that cannot open reports `degraded`. */
  open(): Promise<void>;
  /** `span`: where `text` sits in the row's whole translation. `language`: an app language code. `home`: see `SpeechEvents.audio`. */
  speak(ref: Ref, text: string, span: TextRange, language: string, home?: LegName): void;
  endUtterance(ref: Ref): void;
  setOn(on: boolean): void;
  /** The transcription connection came back: let a half-open connection go. */
  recycle?(): void;
  close(): void;
}
