/**
 * The turn detector's vocabulary: the trace its core writes, what it delivers
 * to the recognizer on one ordered port, and its bounds (spec §3, §3.1).
 *
 * Positions are 16 kHz sample indices on the leg's timeline, counted from the
 * leg's first audio chunk; intervals are half-open, `[from, to)`.
 */
import type { SegmentEnd, VadWebConfig } from '../../types';
import type { SegmentLimit } from './max-speech-frames';

export type SegmentEndedBy = SegmentEnd['endedBy'];

/** What the core decided, in the order it decided it. Both outputs (segments, audio and marks) are built from it. */
export type TurnTrace =
  /**
   * Real 16 kHz samples processed; a drained partial frame is shorter than 512. `raw` is the input samples that
   * produced them, split at round(to · inputRate / 16000) (768 per full frame at 24 kHz); a partial frame takes
   * everything received.
   */
  | { kind: 'frame'; from: number; to: number; samples: Float32Array; raw: Int16Array }
  /** A segment will start at `at` (automatic turns: pre-pad included, never before the last close). */
  | { kind: 'open'; at: number; press?: number }
  /**
   * The open segment would count if it ended now (automatic turns: its speech frames reached minSpeech, or a
   * continuation was heard; manual turns: at the open). Once per open, never before it.
   */
  | { kind: 'confirm' }
  | { kind: 'close'; from: number; to: number; endedBy: SegmentEndedBy; press?: number; smartTurnProbability?: number }
  /** An open segment that ends as no segment (a misfire nobody keeps). */
  | { kind: 'drop'; from: number; to: number }
  | { kind: 'cancel'; press: number }
  | { kind: 'drained' };

export interface DetectorSegment {
  type: 'segment';
  epoch: number;
  seq: number;
  press?: number;
  audio: Float32Array;
  start: number;
  end: number;
  endedBy: SegmentEndedBy;
  smartTurnProbability?: number;
}
export interface DetectorCancel { type: 'cancel'; epoch: number; seq: number; press: number }
export interface DetectorDrained { type: 'drained'; epoch: number; seq: number }
/**
 * The epoch both ends start at. A stop raises it (the adapter's counter starts here, so its first `stop()`
 * sends `INITIAL_EPOCH + 1`); a stop that does not exceed the current epoch changes nothing on either end.
 */
export const INITIAL_EPOCH = 1;
/** Detector → recognizer, one ordered port. */
export type DetectorOutput = DetectorSegment | DetectorCancel | DetectorDrained;
/** Recognizer → detector, the same port: the recognizer started decoding `seq`. */
export interface RecognizerTaken { type: 'taken'; epoch: number; seq: number }

/**
 * What the recognizer takes from the detector: `segments` (one utterance at a time, for the offline recognizers) or
 * `marks` (the leg's audio relayed in order with `start`, `end` and `cancel` marks between its samples, for a
 * recognizer that holds the audio itself: Voxtral 4B, Local Native).
 */
export type DetectorDelivery = 'segments' | 'marks';
/** The marks delivery on the output port: the leg's input audio at {@link DETECTOR_INPUT_SAMPLE_RATE}, and marks between its samples. */
export type MarksOutput =
  | { type: 'audio'; pcm: Int16Array }
  /**
   * `back` (16 kHz samples, a cap's `end` only, with `cutBack`): the cap was cut back at a pause that many samples
   * before the mark, so the consumer can end the segment there and open the next one with the audio after it.
   */
  | { type: 'mark'; event: 'start' | 'confirm' | 'end' | 'cancel'; back?: number }
  /** A drain: everything the leg held at the drain (audio and marks) has been delivered, in order, before this. */
  | { type: 'drained' };
/** The rate the leg's audio reaches the detector at, and so the rate of a marks delivery's `audio`. */
export const DETECTOR_INPUT_SAMPLE_RATE = 24000;

export type TurnFailureCode = 'turn_detection_overloaded' | 'turn_detection_unavailable';
export type DetectorNotice = { type: 'speech_start' } | { type: 'failed'; code: TurnFailureCode; message: string };

/** Unprocessed input beyond this fails the leg (C3). */
export const INPUT_BACKLOG_SECONDS = 2;
/** Segments waiting for the recognizer beyond this fail the leg (C3). */
export const DECODE_QUEUE_SEGMENTS = 5;
/** Audio waiting ahead of the newest segment beyond this fails the leg (C3). */
export const DECODE_QUEUE_SECONDS = 30;

/** The notice for both overloads (input and decode queue), verbatim. */
export function overloadedNotice(): DetectorNotice {
  return { type: 'failed', code: 'turn_detection_overloaded', message: 'Turn detection cannot keep up on this device.' };
}

/** Main thread → detector worker. The worker transfers `output` and `turnPort` ownership on arrival. */
export interface DetectorInitMessage {
  type: 'init';
  turns: 'auto' | 'manual';
  vad: VadWebConfig;
  limit: SegmentLimit;
  /** What goes on `output`; segments when absent. */
  delivery?: DetectorDelivery;
  /** Marks only: a cap cuts back at a pause, and its `end` mark says how far back (`back`). */
  cutBack?: boolean;
  output: MessagePort;
  turnPort?: MessagePort;
  ortWasmBaseUrl: string;
  vadModelUrl: string;
}
export type DetectorInbound =
  | DetectorInitMessage
  | { type: 'audio'; pcm: Int16Array; sampleRate: number }
  | { type: 'begin'; press: number }
  | { type: 'drain'; press?: number }
  | { type: 'cancel'; press: number }
  | { type: 'stop'; epoch: number }
  | { type: 'dispose' };
/** Detector worker → main thread. `error` before `ready` fails the init; after it, a notice stands in for it. */
export type DetectorOutbound =
  | { type: 'ready'; loadTimeMs: number }
  | DetectorNotice
  | { type: 'error'; error: string; code?: TurnFailureCode };
