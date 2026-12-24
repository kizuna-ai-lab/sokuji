/**
 * The pre-buffer for streamed speech (streaming design §5.4): while a sentence's audio streams in, hold it only as
 * long as generation needs to stay ahead of playback, then play. Never longer than the whole sentence (end() releases
 * what is held), so a streamed sentence never starts later than an unstreamed one would.
 *
 * The rule, from the audio received so far in this sentence:
 *   rate      = audio seconds per wall second: from the second arrival on, the audio after the first over the time since
 *               it; before that the last sentence's rate, else 1/rtf, else 1/TTS_ASSUMED_RTF
 *   remaining = the estimated sentence length minus the audio received (never below 0)
 *   deficit   = remaining / rate − remaining / playbackRate: generation still to come beyond the audio still to come,
 *               which the client plays at `playbackRate` (the unified speed's client share; 1 when it plays as made)
 *   gap       = max(largest chunk seen, the family's expected chunk) / rate: how long the next chunk can take to arrive
 *   stage     = with playbackRate ≠ 1, what the speed stage keeps out of the queue: max(that chunk, STRETCH_PRE_ROLL_S) /
 *               playbackRate + FIXED_STARVE_MARGIN_S (stageLeadS); 0 at 1
 *   start when held / playbackRate + ahead ≥ SAFETY · deficit + gap + LEAD_S + stage, `ahead` being the wall time of what
 *   this pacer already released that has not played yet (the sentence before, still sounding).
 */
import { LEAD_S, STARVED_S } from '../../lib/audio/clipQueue';
import { FIXED_STARVE_MARGIN_S, STRETCH_PRE_ROLL_S } from '../../lib/audio/speed/constants';
import { RATE_EPSILON } from '../../lib/audio/speed/setting';
import { SAMPLE_RATE } from '../../lib/contract/adapter';
import { TTS_ASSUMED_RTF, appliedSpeed, estimateSpeechSeconds } from '../../lib/local-inference/native/speechTiming';

/** The engine's coalescing block (electron/engine/tts/coalesce.ts COALESCE_S): the chunk size of a family with no
 *  entry below. */
export const DEFAULT_EXPECTED_CHUNK_S = 0.25;

/** The largest block a family's stream reaches after coalescing: families whose chunks grow (qwen3: 1, 2, 4, 8, 12
 *  frames) outgrow "the largest seen so far". Set from the BigBlack latency traces (GPU and CPU, 20 sentences per
 *  card): the largest block after the first, through the engine's Coalescer, rounded up to 10 ms. Families at or
 *  below DEFAULT_EXPECTED_CHUNK_S have no entry, among them those that deliver a sentence as one chunk (audio8_tts,
 *  index_tts2, kokoro_tts, plapre, supertonic). 80 ms frames coalesce to 0.32 s (four frames pass 0.25 s). */
export const EXPECTED_CHUNK_BY_FAMILY: Readonly<Record<string, number>> = {
  zonos3: 1.07, qwen3_tts: 0.96, dots_tts_mf: 0.8, dots_tts_soar: 0.8, voxcpm2: 0.64, neutts: 0.5, irodori_tts: 0.48,
  ming3_tts: 0.4, m5_tts_voiceclone: 0.32, m5_tts_customvoice: 0.32, moss_tts_nano: 0.32, pocket_tts: 0.32,
  voxcpm1: 0.32, lfm2_audio_en: 0.32, lfm2_audio_ja: 0.32, lfm3_audio: 0.32, vibevoice: 0.27,
  // batch 3 (BigBlack round 5, same method)
  sopro_tts: 1.07, gradium_phonon: 0.32, pocket_tts_small: 0.32,
  // batch 4 (BigBlack, same method; zipvoice has none: its later blocks are whole 128-character text chunks)
  breeze_tts: 1.28, fish_audio: 0.28, voxtral_tts: 2.0,
  // batch 5 (GB10 GPU, 5 sentences a language: a block's length is the model's, not the machine's)
  qwen3_tts_custom: 0.96, libra_tts: 0.96, irodori_tts_v5: 0.48, gigaedge_tts: 0.41, gradium_phonon_40m: 0.32,
};

export function expectedChunkS(family: string | undefined): number {
  return (family !== undefined ? EXPECTED_CHUNK_BY_FAMILY[family] : undefined) ?? DEFAULT_EXPECTED_CHUNK_S;
}

/** Multiplies the deficit. 1 from the BigBlack traces: 1.1 to 1.5 pass no further card. The two that still stall
 *  (irodori and m5 voiceclone on CPU) generate slower than real time and run past their length estimate, and start
 *  later than offline at any margin. */
export const SAFETY = 1;

export interface Arrival { atMs: number; durS: number }

export interface HoldInputs {
  /** The sentence's estimated length, seconds. */
  estimateS: number;
  /** The load-time rtf (synthesis time / audio time); 0 = unknown. */
  rtf: number;
  /** The last finished sentence's measured rate, when it had two arrivals. */
  previousRate: number | null;
  expectedChunkS: number;
  /** This sentence's chunks as they arrived. */
  arrivals: readonly Arrival[];
  /** Audio of this sentence held back, seconds. */
  heldS: number;
  /** Audio already released that has not played yet, seconds. */
  aheadS: number;
  /** The rate the client plays this audio at, ratio. Absent: 1. */
  playbackRate?: number;
}

/** The shortest span between a sentence's first and last arrival that counts as a measured rate. Shorter (two blocks
 *  landing together after a busy event loop, or a wall-clock step backwards) says nothing about the card's speed and
 *  would read as near-infinite, starting a slow card at once; it falls back to the last sentence's rate or 1/rtf. */
export const MIN_RATE_SPAN_MS = 50;

/** Audio seconds generated per wall second. */
export function generationRate(i: Pick<HoldInputs, 'rtf' | 'previousRate' | 'arrivals'>): number {
  const a = i.arrivals;
  if (a.length >= 2) {
    const spanMs = a[a.length - 1].atMs - a[0].atMs;
    if (spanMs >= MIN_RATE_SPAN_MS) {
      let audio = 0;
      for (let k = 1; k < a.length; k++) audio += a[k].durS;
      return audio / (spanMs / 1000);
    }
  }
  if (i.previousRate !== null && i.previousRate > 0) return i.previousRate;
  return 1 / (i.rtf > 0 ? i.rtf : TTS_ASSUMED_RTF);
}

export function shouldStart(i: HoldInputs): boolean {
  const rate = generationRate(i);
  let received = 0;
  let largest = 0;
  for (const a of i.arrivals) { received += a.durS; largest = Math.max(largest, a.durS); }
  const remaining = Math.max(0, i.estimateS - received);
  const play = i.playbackRate !== undefined && Number.isFinite(i.playbackRate) && i.playbackRate > 0 ? i.playbackRate : 1;
  const deficit = Number.isFinite(rate) ? Math.max(0, remaining / rate - remaining / play) : 0;
  const chunkS = Math.max(largest, i.expectedChunkS);
  const gap = Number.isFinite(rate) ? chunkS / rate : 0;
  // What is held plays for heldS / play of wall time; `aheadS` is already wall time (the tail advances at the client's rate).
  return i.heldS / play + i.aheadS >= SAFETY * deficit + gap + LEAD_S + stageLeadS(play, chunkS);
}

/**
 * Wall seconds of released audio that a client stretching it (`play` ≠ 1) does not have queued: the speed stage keeps
 * the stretcher's pre-roll out of the queue, and returns a clip only once the stretcher's output has passed its end, so
 * the last chunk released stays out whole until the next one comes; and it flushes when FIXED_STARVE_MARGIN_S is left.
 */
export function stageLeadS(play: number, chunkS: number): number {
  if (Math.abs(play - 1) < RATE_EPSILON) return 0;
  return Math.max(chunkS, STRETCH_PRE_ROLL_S) / play + FIXED_STARVE_MARGIN_S;
}

/**
 * Where released audio plays, as ClipQueue.enqueue schedules it: a release continues at the tail while more than
 * STARVED_S of it is ahead of the clock, else starts one lead ahead; a restart after the first release is a stall.
 * The client plays at `playbackRate`, so each release takes its length divided by it.
 */
export function projectPlayback(releases: readonly Arrival[], tailMs = 0, leadS = LEAD_S, playbackRate = 1): { stalls: number; stallMs: number; tailMs: number } {
  let tail = tailMs;
  let stalls = 0;
  let stallMs = 0;
  releases.forEach((r, k) => {
    const continues = tail > r.atMs + STARVED_S * 1000;
    const at = continues ? tail : r.atMs + leadS * 1000;
    if (!continues && k > 0) { stalls++; stallMs += at - tail; }
    tail = at + (r.durS / playbackRate) * 1000;
  });
  return { stalls, stallMs, tailMs: tail };
}

export interface SentenceReport {
  /** From begin() to the first release; null when nothing was released. */
  waitMs: number | null;
  /** From begin() to the first chunk; null when none came. */
  firstChunkMs: number | null;
  chunks: number;
  stalls: number;
  stallMs: number;
  /** The sentence's measured rate (audio s per wall s); NaN with fewer than two arrivals. */
  rate: number;
}

/** One translation's streamed speech (one speakNative call): sentences one after another, each held by the rule. */
export class SpeechPacer {
  private readonly family: string | undefined;
  private readonly rtf: number;
  /** The speed the family speaks at (the setting for one that honours it, else 1). */
  private readonly speed: number;
  /** The rate the client plays the clips at, ratio. */
  private readonly playbackRate: number;
  private readonly now: () => number;
  private readonly releaseFn: (pcm: Int16Array) => void;
  /** Where everything this pacer released ends, projected as ClipQueue plays it. */
  private tailMs = 0;
  private previousRate: number | null = null;
  // The current sentence.
  private beginMs = 0;
  private estimateS = 0;
  private arrivals: Arrival[] = [];
  private held: Int16Array[] = [];
  private heldS = 0;
  private started = false;
  private waitMs: number | null = null;
  private releases: Arrival[] = [];
  private tailAtBegin = 0;
  /** The current sentence was cancelled: none of it plays, not even a chunk that arrives after drop(). */
  private droppedSentence = false;

  constructor(o: { rtf: number; family?: string; speed?: number; playbackRate?: number; now: () => number; release: (pcm: Int16Array) => void }) {
    this.rtf = o.rtf;
    this.family = o.family;
    this.speed = appliedSpeed(o.family, o.speed ?? 1);
    this.playbackRate = o.playbackRate !== undefined && Number.isFinite(o.playbackRate) && o.playbackRate > 0 ? o.playbackRate : 1;
    this.now = o.now;
    this.releaseFn = o.release;
  }

  begin(sentence: string): void {
    this.beginMs = this.now();
    this.estimateS = estimateSpeechSeconds(sentence, this.speed);
    this.arrivals = [];
    this.held = [];
    this.heldS = 0;
    this.started = false;
    this.waitMs = null;
    this.releases = [];
    this.tailAtBegin = this.tailMs;
    this.droppedSentence = false;
  }

  push(pcm: Int16Array): void {
    if (pcm.length === 0) return;
    const t = this.now();
    const durS = pcm.length / SAMPLE_RATE;
    this.arrivals.push({ atMs: t, durS });
    if (this.started) { this.release(pcm, t); return; }
    this.held.push(pcm);
    this.heldS += durS;
    const start = shouldStart({
      estimateS: this.estimateS, rtf: this.rtf, previousRate: this.previousRate, expectedChunkS: expectedChunkS(this.family),
      arrivals: this.arrivals, heldS: this.heldS, aheadS: Math.max(0, (this.tailMs - t) / 1000), playbackRate: this.playbackRate,
    });
    if (start) this.releaseHeld(t);
  }

  /** The sentence ended: whatever is still held plays now. */
  end(): SentenceReport {
    if (!this.started && this.held.length > 0) this.releaseHeld(this.now());
    const rate = this.arrivals.length >= 2 ? generationRate({ rtf: this.rtf, previousRate: null, arrivals: this.arrivals }) : NaN;
    if (Number.isFinite(rate) && rate > 0) this.previousRate = rate;
    const { stalls, stallMs } = projectPlayback(this.releases, this.tailAtBegin, LEAD_S, this.playbackRate);
    return {
      waitMs: this.waitMs,
      firstChunkMs: this.arrivals.length > 0 ? this.arrivals[0].atMs - this.beginMs : null,
      chunks: this.arrivals.length,
      stalls,
      stallMs,
      rate,
    };
  }

  /** The sentence was cancelled: nothing held plays. */
  drop(): void {
    this.held = [];
    this.heldS = 0;
    this.started = true;   // a late push of the cancelled sentence must not start it either
    this.arrivals = [];
    this.releases = [];
    this.droppedSentence = true;
  }

  private releaseHeld(t: number): void {
    this.started = true;
    this.waitMs = t - this.beginMs;
    const held = this.held;
    this.held = [];
    this.heldS = 0;
    for (const pcm of held) this.release(pcm, t);
  }

  private release(pcm: Int16Array, t: number): void {
    if (this.droppedSentence) return;
    const durS = pcm.length / SAMPLE_RATE;
    const at = this.tailMs > t + STARVED_S * 1000 ? this.tailMs : t + LEAD_S * 1000;
    this.tailMs = at + (durS / this.playbackRate) * 1000;
    this.releases.push({ atMs: t, durS });
    this.releaseFn(pcm);
  }
}
