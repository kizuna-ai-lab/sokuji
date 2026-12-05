/**
 * The catch-up stage (design §4): between `playback.audio()` and the per-voice
 * `ClipQueue`. Each clip is trimmed (when enabled) and enqueued whole, once,
 * under its own key. The stretch port types are declared here for the worker
 * path; the direct path below never uses them.
 */
import type { Clock } from '../../contract/clock';
import type { LegName } from '../../conversation/types';
import type { ClipQueue } from '../clipQueue';
import type { ClipKey } from '../playback';
import { SilenceTrimmer } from './silence';

export interface ClipFacts { hint?: number; engine?: number }

/** The main thread's view of the stretch worker. */
export interface StretchClip { id: number; samples: Float32Array; hint: number; engine: number }
export interface StretchedClip { id: number; samples: Float32Array; rateMean: number; rateMax: number }
export interface StretchReply {
  /** Clips whose output is complete, in input order. */
  clips: StretchedClip[];
  /** Input is held in the worker (pre-roll or the stretcher's tail). */
  holding: boolean;
  /** The voice's stream is entered. */
  stretching: boolean;
  /** Cumulative per voice. */
  entries: number; exits: number; starved: number;
}
export interface StretchPort {
  /** `aheadS`: the voice's queued seconds when sent. Rejects on any failure, a timeout included; `'unavailable'` when the worker or its WASM cannot start. */
  push(voice: LegName, clips: StretchClip[], aheadS: number): Promise<StretchReply>;
  /** Release what the voice's stream holds and return it to pass. */
  flush(voice: LegName): Promise<StretchReply>;
  reset(voice: LegName): void;
  dispose(): void;
}
export interface CatchUpOptions {
  /** Read at each clip. */
  enabled(): boolean;
  /** Absent: trimming only (phase 1, and a page whose worker cannot start). */
  stretcher?: StretchPort;
}

export class CatchUpStage {
  private readonly trimmers: Record<LegName, SilenceTrimmer> = {
    speaker: new SilenceTrimmer(),
    participant: new SilenceTrimmer(),
  };

  /** Per voice, clips that wait for the queue (always 0 on the direct path; the stretch path counts them in and out). */
  private readonly held: Record<LegName, number> = { speaker: 0, participant: 0 };

  constructor(
    private readonly queues: Readonly<Record<LegName, ClipQueue<ClipKey>>>,
    private readonly options: CatchUpOptions,
    // Kept for the stretch path (reply deadlines); the direct path does not read it.
    _clock: Pick<Clock, 'now' | 'setTimeout'>,
  ) {}

  push(voice: LegName, key: ClipKey, pcm: Int16Array, _facts?: ClipFacts): void {
    const queue = this.queues[voice];
    if (!this.options.enabled()) {
      queue.enqueue(key, pcm);
      return;
    }
    const idle = queue.pending === 0 && this.holding(voice) === 0;
    queue.enqueue(key, this.trimmers[voice].trim(pcm, idle).pcm);
  }

  /** Clips of this voice waiting or in the worker. */
  holding(voice: LegName): number {
    return this.held[voice];
  }

  clear(voice?: LegName): void {
    for (const v of voice ? [voice] : (['speaker', 'participant'] as const)) {
      this.trimmers[v].reset();
      this.held[v] = 0;
    }
  }

  dispose(): void {
    this.clear();
  }
}
