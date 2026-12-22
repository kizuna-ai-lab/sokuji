/**
 * The speed stage (design §4, §6.2-6.3): between `playback.audio()` and the
 * per-voice `ClipQueue`. Each clip is trimmed (in auto mode) and enqueued
 * whole, once, under its own key, in arrival order.
 *
 * Direct path: a clip of a voice that is not behind goes straight to the
 * queue. Worker path: otherwise it goes to the voice's streaming stretcher,
 * one message in flight per voice; clips that arrive meanwhile go together in
 * the next push. The stage keeps each clip's trimmed pcm until it comes back,
 * so a failed call plays them at 1×, and so does a call still in flight when the voice's queue would run dry.
 */
import type { Clock } from '../../contract/clock';
import { SAMPLE_RATE } from '../../contract/adapter';
import type { LegName } from '../../conversation/types';
import { describeCause, reportError, reportWarning } from '../../diagnostics/report';
import type { ClipEnd, ClipQueue } from '../clipQueue';
import type { ClipKey } from '../clipKey';
import { FIXED_ENTRY_WAIT_MS, FIXED_STARVE_MARGIN_S, STARVE_MARGIN_S, STRETCH_FAILURES_OFF } from './constants';
import { blockTarget, mayEnter } from './control';
import { RATE_EPSILON, type PlaybackSpeed } from './setting';
import { SilenceTrimmer } from './silence';

export interface ClipFacts {
  hint?: number; engine?: number;
  /** Fixed mode: the client rate of this clip (design §4.3). Absent (the facts failed), not finite or not above 0: 1. */
  rate?: number;
}

/** The main thread's view of the stretch worker. */
export interface StretchClip {
  id: number; samples: Float32Array; hint: number; engine: number;
  /** The user's maximum speed: engine × rate stays within it. Missing or not finite, the worker reads DEFAULT_MAX_SPEED. */
  cap: number;
  /**
   * A fixed client rate: present, the clip plays at exactly this rate (below 1 too), whatever the backlog, hint, engine
   * factor or cap. Not a finite number above 0, the worker reads it as absent.
   * The stage NEVER sends a rate of 1 (within RATE_EPSILON): such a clip goes straight to the queue, after what the
   * voice holds. The worker takes a near-1 rate for 1 only in pass, so one sent while the stream stretches would keep
   * it stretching at about 1 with no exit.
   */
  rate?: number;
}
export interface StretchedClip { id: number; samples: Float32Array; rateMean: number; rateMax: number }
export interface StretchReply {
  /** Clips whose output is complete, in input order. */
  clips: StretchedClip[];
  /** Input is held in the worker (pre-roll or the stretcher's tail). */
  holding: boolean;
  /** The voice's stream is entered. */
  stretching: boolean;
  /** The stream is gathering its pre-roll: what it holds has not reached the stretcher yet, and a flush releases it at 1. */
  entering: boolean;
  /** A starvation flush left a rate above 1 that the next entry would start at: clips keep going to the worker, which passes or enters them. */
  carrying?: boolean;
  /** Cumulative per voice. */
  entries: number; exits: number; starved: number;
}
export interface StretchPort {
  /**
   * `aheadS`: the voice's queued seconds when sent. Transfers (detaches) the clips' sample buffers: the caller keeps
   * its own copy. `atS`: the run clock (seconds) when sent, the time base of the rate a flush carries. Rejects on any failure, a timeout included; `'unavailable'` when the worker or its WASM cannot start.
   */
  push(voice: LegName, clips: StretchClip[], aheadS: number, atS: number): Promise<StretchReply>;
  /** Release what the voice's stream holds and return it to pass. */
  flush(voice: LegName, atS: number): Promise<StretchReply>;
  reset(voice: LegName): void;
  dispose(): void;
}
export interface SpeedOptions {
  /** The playback speed setting, read at each clip. Auto: `max` is the user's maximum speed. Fixed: every clip plays at its `facts.rate`. */
  speed(): PlaybackSpeed;
  /** Absent: trimming only (phase 1, and a page whose worker cannot start). The stage owns it: `dispose()` disposes it. */
  stretcher?: StretchPort;
}

export interface ClipReport {
  voice: LegName; key: ClipKey;
  /** Run clock ms. */ arrivedAt: number;
  /** Seconds received (before trimming); `outS`: seconds enqueued; `stretchedS`: trimmed seconds that went through the worker. */ inS: number; trimmedS: number; outS: number; stretchedS: number; rateMean: number; rateMax: number; engine: number;
  /** Backlog when the clip arrived (design §6.1). */ backlogS: number;
  /** Scheduled end on the run clock: clock.now() + queue.ahead() · 1000, read right after the enqueue (the tail is then the clip's end). */ endAt: number;
  /** What the voice's stream did since its previous report (the worker counts for the page; a run sums these): never below 0. */ entries: number; exits: number; starved: number;
  fallback?: true;
  /** Stretching is off for the page (its worker failed): on every report from the turn-off on, so a run can observe it. */
  stretchOff?: true;
}

/** Int16 pcm as Float32 samples (÷ 32768), in a fresh buffer. */
export function toFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 32768;
  return out;
}

/** Float32 samples as Int16 pcm (× 32768, rounded, clamped). */
export function toInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
  return out;
}

const VOICES = ['speaker', 'participant'] as const;
const seconds = (pcm: { length: number }) => pcm.length / SAMPLE_RATE;
/** A hint or engine factor as the worker takes it: finite and at least 1, else 1 (none). */
const factor = (x: number | undefined) => (x !== undefined && Number.isFinite(x) && x >= 1 ? x : 1);

/** A clip as it arrived and was trimmed; the worker path keeps it until it is enqueued. */
interface Clip {
  id: number; key: ClipKey;
  /** Trimmed: what the queue would take at 1×. */
  pcm: Int16Array;
  hint: number; engine: number; cap: number;
  /** Fixed mode: the rate to send, never 1. */
  rate?: number;
  arrivedAt: number; inS: number; backlogS: number;
}

/** What happened to a clip on its way to the queue, for its report. */
type Outcome = Pick<ClipReport, 'stretchedS' | 'rateMean' | 'rateMax'> & { fallback?: true };
const AT_1X: Outcome = { stretchedS: 0, rateMean: 1, rateMax: 1 };

/** One voice's state on the worker path. */
interface Voice {
  readonly trimmer: SilenceTrimmer;
  /** Arrived, not yet sent. */
  waiting: Clip[];
  /** Sent, not yet returned (in flight, or held in the worker). */
  sent: Clip[];
  /** A push or flush is in flight. */
  busy: boolean;
  /** Bumped by every clear and fallback: an answer to a call made before it is dropped. */
  generation: number;
  /** Bumped by every explicit clear (dispose included), not by a fallback: a late result of a call made before one counts nothing. */
  clears: number;
  /** Sent to the worker since its last reset. */
  touched: boolean;
  /** The last reply's stream state and counts. */
  last: Pick<StretchReply, 'holding' | 'stretching' | 'carrying' | 'entries' | 'exits' | 'starved'>;
  /** The worker's cumulative counts as of the voice's previous report. */
  counted: Pick<StretchReply, 'entries' | 'exits' | 'starved'>;
  /** Cancels the starvation timer. */
  starve: (() => void) | null;
}

export class SpeedStage {
  private readonly voices: Record<LegName, Voice> = { speaker: newVoice(), participant: newVoice() };
  private readonly reportListeners = new Set<(r: ClipReport) => void>();
  private readonly endListeners = new Set<(voice: LegName, key: ClipKey, how: ClipEnd) => void>();
  private readonly changeListeners = new Set<(voice: LegName) => void>();
  private readonly stretchOffListeners = new Set<(voice: LegName) => void>();
  private nextId = 1;
  /** Consecutive failed calls, across voices; a reply resets it. */
  private failures = 0;
  /** Stretching is off for the page (or the stage is disposed): trimming only. */
  private off = false;
  /** The worker failed and stretching is (being) turned off for the page; a disposed stage is `off` too, but that is no failure a run is told of. */
  private stretchOff = false;

  constructor(
    private readonly queues: Readonly<Record<LegName, ClipQueue<ClipKey>>>,
    private readonly options: SpeedOptions,
    private readonly clock: Pick<Clock, 'now' | 'setTimeout'>,
  ) {
    for (const voice of VOICES) queues[voice].onEnd((key, how) => this.ended(voice, key, how));
  }

  /** Takes the clip; false when none of it will play: it had no pcm, or trimming left none. */
  push(voice: LegName, key: ClipKey, pcm: Int16Array, facts?: ClipFacts): boolean {
    const v = this.voices[voice];
    const speed = this.options.speed();
    const fixed = speed.mode === 'fixed';
    const rate = fixed ? clientRate(facts?.rate) : 1;
    const arrival = {
      id: this.nextId++, key, hint: fixed ? 1 : factor(facts?.hint), engine: fixed ? 1 : factor(facts?.engine), cap: speed.max,
      arrivedAt: this.clock.now(), inS: seconds(pcm), backlogS: this.backlogS(voice),
    };
    if (fixed) {
      // Fixed: no trimming, no hint, no engine factor. Nothing of auto's run state outlives the mode.
      v.trimmer.reset();
      if (rate === 1 || this.off || !this.options.stretcher) {
        // At 1×: what the worker has plays first, at 1×, so the voice keeps its order; then the clip as it came.
        if (this.holding(voice) > 0) this.drain(voice);
        if (v.last.stretching || v.last.carrying) this.forget(voice);
        this.enqueue(voice, { ...arrival, pcm }, pcm, AT_1X);
        return pcm.length > 0;
      }
      v.waiting.push({ ...arrival, pcm, rate });
      this.changed(voice);
      this.send(voice);
      return pcm.length > 0;
    }
    const idle = this.queues[voice].pending === 0 && this.holding(voice) === 0;
    const clip: Clip = { ...arrival, pcm: v.trimmer.trim(pcm, idle).pcm };
    if (this.direct(voice, clip)) {
      this.enqueue(voice, clip, clip.pcm, AT_1X);
      return clip.pcm.length > 0;
    }
    v.waiting.push(clip);
    this.changed(voice);
    this.send(voice);
    return clip.pcm.length > 0;
  }

  /** Clips of this voice waiting or in the worker. */
  holding(voice: LegName): number {
    const v = this.voices[voice];
    return v.waiting.length + v.sent.length;
  }

  /**
   * Queued seconds plus what the worker will still return, for the engine factor's lag (design §6.5). Clips waiting
   * or in the worker count at 1× (their trimmed seconds): the rate they will come out at is not known yet.
   */
  backlogS(voice: LegName): number {
    const v = this.voices[voice];
    let s = this.queues[voice].ahead();
    for (const c of v.waiting) s += seconds(c.pcm);
    for (const c of v.sent) s += seconds(c.pcm);
    return s;
  }

  onReport(listener: (r: ClipReport) => void): () => void {
    this.reportListeners.add(listener);
    return () => { this.reportListeners.delete(listener); };
  }

  /** Called once for every clip pushed, when nothing more of it will play. One with nothing to play counts as played. */
  onClipEnd(listener: (voice: LegName, key: ClipKey, how: ClipEnd) => void): () => void {
    this.endListeners.add(listener);
    return () => { this.endListeners.delete(listener); };
  }

  /** Called once, when stretching is turned off for the page (not on dispose), with the voice of the failing call. */
  onStretchOff(listener: (voice: LegName) => void): () => void {
    this.stretchOffListeners.add(listener);
    return () => { this.stretchOffListeners.delete(listener); };
  }

  /** Called when `holding(voice)` may have changed without the voice's queue saying so. */
  onChange(listener: (voice: LegName) => void): () => void {
    this.changeListeners.add(listener);
    return () => { this.changeListeners.delete(listener); };
  }

  /**
   * Drops what waits or is in the worker (nothing of it plays), resets the voice's stretcher and trimmer. The stream
   * events of that audio are dropped with it: the next run on the stage reports none of them.
   */
  clear(voice?: LegName): void {
    for (const name of voice ? [voice] : VOICES) {
      const v = this.voices[name];
      v.trimmer.reset();
      v.clears += 1;
      const dropped = [...v.sent, ...v.waiting];
      this.forget(name);
      for (const clip of dropped) this.ended(name, clip.key, 'dropped');
      v.counted = { entries: v.last.entries, exits: v.last.exits, starved: v.last.starved };
      this.changed(name);
    }
  }

  dispose(): void {
    this.clear();
    this.off = true;
    this.options.stretcher?.dispose();
  }

  /** Straight to the queue: no worker, or the voice has nothing in it, its stream is in pass, and the clip would not enter. */
  private direct(voice: LegName, clip: Clip): boolean {
    if (this.off || !this.options.stretcher) return true;
    const v = this.voices[voice];
    if (this.holding(voice) > 0 || v.last.holding || v.last.stretching || v.last.carrying) return false;
    const aheadS = this.queues[voice].ahead();
    const target = blockTarget({ backlogS: aheadS, hint: clip.hint, engine: clip.engine, cap: clip.cap });
    return !mayEnter({ target, aheadS, clipS: seconds(clip.pcm) });
  }

  /** Sends what waits, unless a message is in flight: its reply sends the rest. */
  private send(voice: LegName): void {
    const v = this.voices[voice];
    const port = this.options.stretcher;
    if (!port || v.busy || v.waiting.length === 0) return;
    const clips = v.waiting;
    v.waiting = [];
    v.sent.push(...clips);
    v.touched = true;
    // Fresh Float32 copies: the port may transfer them, and the stage keeps the Int16 pcm for a fallback.
    const batch: StretchClip[] = clips.map((c) => ({ id: c.id, samples: toFloat32(c.pcm), hint: c.hint, engine: c.engine, cap: c.cap, ...(c.rate !== undefined ? { rate: c.rate } : {}) }));
    this.call(voice, () => port.push(voice, batch, this.queues[voice].ahead(), this.clock.now() / 1000));
  }

  /** Asks the worker to release what it holds: the queue is about to run dry. */
  private flush(voice: LegName): void {
    const v = this.voices[voice];
    const port = this.options.stretcher;
    if (!port || v.busy || v.sent.length === 0) return;
    this.call(voice, () => port.flush(voice, this.clock.now() / 1000));
  }

  private call(voice: LegName, make: () => Promise<StretchReply>): void {
    const v = this.voices[voice];
    this.cancelStarve(v);
    v.busy = true;
    const generation = v.generation;
    const clearsAtCall = v.clears;
    // Drained by its deadline: its clips played without it, but how it ends still tells whether the worker works.
    let overtaken = false;
    // The queue may run dry before the worker answers (its timeout is far longer): the deadline is when it would.
    v.starve = this.clock.setTimeout(() => {
      v.starve = null;
      if (v.busy && v.generation === generation) {
        overtaken = true;
        this.drain(voice);
      }
    }, Math.max(this.queues[voice].ahead(), STARVE_MARGIN_S) * 1000);
    let pending: Promise<StretchReply>;
    try {
      pending = make();
    } catch (error) {
      pending = Promise.reject(error);
    }
    pending
      .then(
        (reply) => {
          if (v.generation === generation) this.onReply(voice, reply);
          else if (overtaken && v.clears === clearsAtCall) this.failures = 0;
          // Asked before a clear: its events belong to dropped audio. The worker's counts are cumulative, so they are
          // taken as counted here, or the next reply would report them.
          if (v.generation !== generation && v.clears !== clearsAtCall) {
            const counts = { entries: reply.entries, exits: reply.exits, starved: reply.starved };
            v.last = { ...v.last, ...counts };
            v.counted = counts;
          }
        },
        (error: unknown) => {
          if (v.generation === generation) this.onFailure(voice, error);
          else if (overtaken && v.clears === clearsAtCall) this.onLateFailure(voice, error);
        },
      )
      .catch((error: unknown) => {
        reportError('PlaybackSpeed', `Handling a stretch reply failed: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:reply' });
      });
  }

  private onReply(voice: LegName, reply: StretchReply): void {
    const v = this.voices[voice];
    v.busy = false;
    this.cancelStarve(v);
    this.failures = 0;
    v.last = { holding: reply.holding, stretching: reply.stretching, carrying: reply.carrying === true, entries: reply.entries, exits: reply.exits, starved: reply.starved };
    try {
      for (const out of reply.clips) {
        const i = v.sent.findIndex((c) => c.id === out.id);
        if (i < 0) continue;
        const [clip] = v.sent.splice(i, 1);
        this.enqueue(voice, clip, toInt16(out.samples), { stretchedS: seconds(clip.pcm), rateMean: out.rateMean, rateMax: out.rateMax });
      }
    } finally {
      this.changed(voice);
    }
    if (v.waiting.length > 0) this.send(voice);
    else if (reply.holding && v.sent.length > 0) this.armStarve(voice);
  }

  /**
   * While the worker holds input and nothing is in flight: flush when the queue falls to its margin, STARVE_MARGIN_S.
   * A fixed stream (unified-speed design §4.3) keeps only FIXED_STARVE_MARGIN_S: its flush plays the held pre-roll at 1×,
   * or ends a stretch the next clip must enter again, so it waits for input as long as the queue plays. With the queue at
   * or below that margin, the voice is (nearly) silent: it waits FIXED_ENTRY_WAIT_MS for the next clip instead of
   * flushing at once.
   */
  private armStarve(voice: LegName): void {
    const v = this.voices[voice];
    const fixed = v.sent[0]?.rate !== undefined;
    let delayMs = (this.queues[voice].ahead() - (fixed ? FIXED_STARVE_MARGIN_S : STARVE_MARGIN_S)) * 1000;
    if (fixed && !(delayMs > 0)) delayMs = FIXED_ENTRY_WAIT_MS;
    if (!(delayMs > 0)) {
      this.flush(voice);
      return;
    }
    v.starve = this.clock.setTimeout(() => {
      v.starve = null;
      this.flush(voice);
    }, delayMs);
  }

  private cancelStarve(v: Voice): void {
    v.starve?.();
    v.starve = null;
  }

  /**
   * A rejected or timed-out call: the voice's clips play at 1×; `unavailable`, or too many in a row, turn stretching
   * off. A disposed port is not the stretcher failing: its clips play too, but count nothing and are no fallback.
   */
  private onFailure(voice: LegName, error: unknown): void {
    const why = error instanceof Error ? error.message : String(error);
    const disposed = why === 'disposed';
    const failures = disposed ? this.failures : this.failures + 1;
    const cause = disposed ? undefined : offCause(why, failures, error);
    // The turn-off is decided: the clips this failure drains already say so.
    if (cause && !this.off) this.stretchOff = true;
    this.drain(voice, !disposed);
    if (disposed) return;
    this.failures = failures;
    if (cause) this.turnOff(voice, cause, error);
  }

  /**
   * A call its deadline drained failed after all: its clips already played at 1×, but the failure counts toward
   * turning stretching off, so a worker that never answers in time is still found out. A call a clear or dispose
   * dropped never gets here.
   */
  private onLateFailure(voice: LegName, error: unknown): void {
    const why = error instanceof Error ? error.message : String(error);
    if (why === 'disposed') return;
    this.failures += 1;
    const cause = offCause(why, this.failures, error);
    if (cause) this.turnOff(voice, cause, error);
  }

  /** The page's one speed warning (the port only rejects): the outcome, and its cause. */
  private turnOff(voice: LegName, cause: string, error: unknown): void {
    if (this.off) return;
    this.off = true;
    this.stretchOff = true;
    const text = this.options.speed().mode === 'fixed'
      ? `Playback speed is off for this page: ${cause}. Translated speech plays at normal speed`
      : `Auto speed is off for this page: ${cause}. Translated speech plays at normal speed; long pauses are still shortened`;
    reportWarning('PlaybackSpeed', text, { cause: error, dedupeKey: 'speed:stretch' });
    for (const name of VOICES) if (this.holding(name) > 0) this.drain(name, true);
    this.stretchOffNotice(voice);
  }

  /** Enqueues what waits or is in the worker as the stage kept it (trimmed, at 1×), in order, and resets the voice. */
  private drain(voice: LegName, fallback = false): void {
    const v = this.voices[voice];
    const clips = [...v.sent, ...v.waiting];
    this.forget(voice);
    const outcome: Outcome = fallback ? { ...AT_1X, fallback: true } : AT_1X;
    for (const clip of clips) this.enqueue(voice, clip, clip.pcm, outcome);
    this.changed(voice);
  }

  /** Drops the voice's worker state: a later answer to an earlier call is ignored, and its stretcher is reset. */
  private forget(voice: LegName): void {
    const v = this.voices[voice];
    v.generation += 1;
    this.cancelStarve(v);
    v.busy = false;
    v.waiting = [];
    v.sent = [];
    v.last = { ...v.last, holding: false, stretching: false, carrying: false };
    if (v.touched) {
      v.touched = false;
      this.options.stretcher?.reset(voice);
    }
  }

  private enqueue(voice: LegName, clip: Clip, pcm: Int16Array, outcome: Outcome): void {
    const queue = this.queues[voice];
    try {
      queue.enqueue(clip.key, pcm);
    } catch (error) {
      // This clip is lost, not the ones behind it, nor the voice's way back to idle.
      reportWarning('PlaybackSpeed', `A clip could not be queued: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:enqueue' });
      this.ended(voice, clip.key, 'dropped');
      return;
    }
    const { entries, exits, starved } = this.newCounts(this.voices[voice]);
    this.report({
      voice, key: clip.key, arrivedAt: clip.arrivedAt, inS: clip.inS, trimmedS: seconds(clip.pcm), outS: seconds(pcm),
      engine: clip.engine, backlogS: clip.backlogS, endAt: this.clock.now() + queue.ahead() * 1000, entries, exits, starved,
      ...outcome,
      ...(this.stretchOff ? { stretchOff: true as const } : {}),
    });
    // The queue took nothing, so it will not say this one ended.
    if (pcm.length === 0) this.ended(voice, clip.key, 'played');
  }

  private ended(voice: LegName, key: ClipKey, how: ClipEnd): void {
    for (const listener of [...this.endListeners]) {
      try {
        listener(voice, key, how);
      } catch (error) {
        reportError('PlaybackSpeed', `A clip-end listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:clipEnd' });
      }
    }
  }

  /** The stream's counts since the previous report. A count below the previous one is a stretcher that started over: its counts are all new. */
  private newCounts(v: Voice): Pick<StretchReply, 'entries' | 'exits' | 'starved'> {
    const { last, counted } = v;
    const restarted = last.entries < counted.entries || last.exits < counted.exits || last.starved < counted.starved;
    const base = restarted ? { entries: 0, exits: 0, starved: 0 } : counted;
    v.counted = { entries: last.entries, exits: last.exits, starved: last.starved };
    return { entries: last.entries - base.entries, exits: last.exits - base.exits, starved: last.starved - base.starved };
  }

  private report(r: ClipReport): void {
    for (const listener of [...this.reportListeners]) {
      try {
        listener(r);
      } catch (error) {
        reportError('PlaybackSpeed', `A clip-report listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:report' });
      }
    }
  }

  private stretchOffNotice(voice: LegName): void {
    for (const listener of [...this.stretchOffListeners]) {
      try {
        listener(voice);
      } catch (error) {
        reportError('PlaybackSpeed', `A stretch-off listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:stretchOff' });
      }
    }
  }

  private changed(voice: LegName): void {
    for (const listener of [...this.changeListeners]) {
      try {
        listener(voice);
      } catch (error) {
        reportError('PlaybackSpeed', `A change listener threw: ${describeCause(error)}`, { cause: error, dedupeKey: 'speed:change' });
      }
    }
  }
}

/** A fixed clip's client rate: 1 when absent, not finite, not above 0 or within RATE_EPSILON of 1. */
function clientRate(rate: number | undefined): number {
  return rate !== undefined && Number.isFinite(rate) && rate > 0 && Math.abs(rate - 1) >= RATE_EPSILON ? rate : 1;
}

/** Why a failed call turns stretching off for the page, if it does. */
function offCause(why: string, failures: number, error: unknown): string | undefined {
  if (why === 'unavailable') return 'the stretch worker could not start';
  return failures >= STRETCH_FAILURES_OFF ? `${failures} stretch requests in a row failed or timed out (the last: ${describeCause(error)})` : undefined;
}

function newVoice(): Voice {
  return {
    trimmer: new SilenceTrimmer(),
    waiting: [], sent: [], busy: false, generation: 0, clears: 0, touched: false,
    last: { holding: false, stretching: false, carrying: false, entries: 0, exits: 0, starved: 0 },
    counted: { entries: 0, exits: 0, starved: 0 },
    starve: null,
  };
}
