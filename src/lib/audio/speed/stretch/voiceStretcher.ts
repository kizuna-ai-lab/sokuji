/**
 * One voice's stream through its streaming stretcher (design §6.2). Clips go in, in order; whole clips come out,
 * each once, in order, under its own id. While the voice is not behind the input is copied through (pass). When a
 * block's target rate exceeds 1 (or a carried rate does, below) and the entry rule holds, the stream enters the
 * stretcher with an `outputSeek` at the start rate (1, or the carried rate), so the next output sample stands for the
 * next input sample; the applied rate then glides at the slew. It leaves at
 * rate 1 on a silent input block (the pipeline flushed at rate 1, then pass), or by `flush()` when input stopped.
 *
 * Output sample o stands for input position p(o) = consumed − inputLatency − r·outputLatency (the header's latency
 * model), interpolated across each block; pass maps 1:1 and a flush tail linearly onto the input it releases. A
 * clip's output is the run of output samples whose p falls in its input range, and it is complete once p passes its
 * end, so every output sample belongs to exactly one clip.
 *
 * A starvation flush from `stretch` leaves the applied rate r behind, with its run-clock time: the entry that follows
 * starts at max(1, r − slew·elapsed) (within the cap over the entry window), so the rate is continuous in time and
 * glides toward 1 while the voice idles. A flush from `entering` leaves the rate it was entering at, unless the input
 * it releases at rate 1 is audible (the same rule as a pass block, below). While a carry
 * above 1 is live the entry rule counts it as a target above 1 (the usual queue or clip-length condition still
 * applies), so a sentence enters at its start. Any non-silent block that passes at rate 1 drops the carry (the
 * listener has heard rate 1, so a later entry starts from 1); silent pass blocks keep it. An exit at silence (rate 1),
 * `reset()` and a missing or non-finite time (`atS`) leave no carry: the rate never changes inside speech except at
 * the slew.
 *
 * Fixed speed (unified-speed design §4.3): a clip that states its `rate` plays at exactly that rate, below 1 too. From
 * pass it enters at once at its rate, whatever the backlog or carry, with the pre-roll taken at that rate (a rate within
 * RATE_EPSILON of 1 passes). While the clip at the input position states a rate, every block runs at it: no target, no
 * slew, no cap, and no exit at silence. A starvation flush releases what is held at the applied rate and leaves no
 * carry (from `entering`, the pre-roll comes back at 1, as for any entry). A clip without a rate after fixed clips takes
 * the auto rules from the applied rate on: it glides at the slew and may exit at silence once back at 1.
 *
 * The reply's `stretching` is true from the entry decision on, pre-roll included; `entering` while the pre-roll is
 * gathered; `carrying` while a carry above 1 is live (the stage then keeps sending clips here instead of straight to
 * the queue). The counters are cumulative for the voice, across `reset()`: `entries` counts `outputSeek`s, `exits`
 * every return from the stretcher to pass (at silence or by `flush()`), `starved` every `flush()` that released held
 * input.
 */
import { BLOCK_MS, FADE_MS, DEFAULT_MAX_SPEED, RATE_SLEW_PER_S, SILENCE_RMS } from '../constants';
import { blockTarget, mayEnter, slew } from '../control';
import { RATE_EPSILON } from '../setting';
import type { StretchClip, StretchedClip, StretchReply } from '../stage';
import { STRETCH_SAMPLE_RATE, type StreamingStretch } from './streamingStretch';

const SR = STRETCH_SAMPLE_RATE;
const BLOCK_S = BLOCK_MS / 1000;
/** Output samples per block. */
const BLOCK = Math.round(SR * BLOCK_S);

export interface VoiceStretcherOptions {
  /** The applied rate's slew limit, per second of output; default `RATE_SLEW_PER_S`. */
  slewPerS?: number;
  /** Called with the applied rate of every stretched block (diagnostics). */
  onBlock?: (rate: number) => void;
}

interface HeldClip {
  readonly clip: StretchClip;
  /** Input positions of its first sample and one past its last, in the voice's input stream. */
  readonly start: number;
  readonly end: number;
  readonly out: Float32Array[];
  outLen: number;
  rateSum: number;
  rateMax: number;
}

export class VoiceStretcher {
  private readonly inputLatency: number;
  private readonly outputLatency: number;
  private readonly slewPerS: number;
  /** Input the stretcher needs for the entry in progress (at `entryRate`). */
  private preRoll = 0;
  private entryRate = 1;
  /** The entry in progress is a fixed clip's: its rate is the clip's, not re-planned under the cap, and a flush carries nothing. */
  private entryFixed = false;
  /** The last sample emitted. */
  private lastSample = 0;
  /** The next stretched block is the first after an entry at a rate other than 1: its start is joined to the input and the last sample out. */
  private joinPending = false;
  /** The entry's push found the queue empty (a real gap played): its join keeps no step toward the last sample out. */
  private entryGap = false;
  /** Run-clock seconds of the entry decision. */
  private entryAt: number | undefined;
  /** The run-clock time of the call being handled. */
  private atS: number | undefined;
  /** The rate a starvation flush left, and when. */
  private carry: { rate: number; at: number } | null = null;
  /** Seconds handed to `slew` per block, so the default slew moves the rate RATE_SLEW_PER_S per second of output. */
  private readonly slewSeconds: number;

  private state: 'pass' | 'entering' | 'stretch' = 'pass';
  /** Clips not yet returned, in input order; together they hold every input sample not yet consumed. */
  private held: HeldClip[] = [];
  /** Input position one past the last sample pushed. */
  private inputEnd = 0;
  /** Input position of the next sample to pass through or feed the stretcher. */
  private consumed = 0;
  /** Input position the next output sample stands for (the entry point while entering). */
  private pNext = 0;
  private applied = 1;
  /** Hint and engine factor of the clip at the input position (the target's); the cap reads the whole pipeline. */
  private hint = 0;
  private engineFactor = 1;
  private cap = DEFAULT_MAX_SPEED;
  /** The rate the clip at the input position states (fixed speed); undefined: the auto rules hold. */
  private fixed: number | undefined;
  private aheadS = 0;
  /** Output produced and not yet returned in a reply. */
  private unreturned = 0;
  private done: StretchedClip[] = [];
  private entries = 0;
  private exits = 0;
  private starved = 0;

  constructor(
    private readonly stretch: StreamingStretch,
    private readonly opts: VoiceStretcherOptions = {},
  ) {
    this.inputLatency = stretch.inputLatency;
    this.outputLatency = stretch.outputLatency;
    const slewPerS = opts.slewPerS !== undefined && Number.isFinite(opts.slewPerS) ? opts.slewPerS : RATE_SLEW_PER_S;
    this.slewPerS = slewPerS;
    this.slewSeconds = (BLOCK_S * slewPerS) / RATE_SLEW_PER_S;
  }

  /**
   * Feeds clips in order; `aheadS`: the voice's queued seconds when they were sent; `atS`: the run clock then, in
   * seconds (the carried rate's time base; none, no carry). Returns the clips completed so far.
   */
  push(clips: readonly StretchClip[], aheadS: number, atS?: number): StretchReply {
    this.atS = Number.isFinite(atS) ? atS : undefined;
    this.aheadS = Number.isFinite(aheadS) ? aheadS : 0;
    for (const clip of clips) {
      const start = this.inputEnd;
      this.inputEnd += clip.samples.length;
      this.held.push({ clip, start, end: this.inputEnd, out: [], outLen: 0, rateSum: 0, rateMax: 0 });
    }
    while (this.step()) this.complete();
    this.complete();
    return this.reply();
  }

  /** Releases what is held and returns to pass at rate 1 (design §6.2, starvation flush). */
  flush(atS?: number): StretchReply {
    this.atS = Number.isFinite(atS) ? atS : undefined;
    if (this.state === 'entering') {
      // The pre-roll never reached the stretcher: it comes back as it is.
      const released = this.read(this.pNext, this.inputEnd - this.pNext);
      this.emitTo(released, this.inputEnd, 1);
      this.toPass();
      this.starved++;
      // Speech released at 1 has been heard at 1: the rate it was entering at is not carried past it, as in pass. A
      // fixed entry's rate is its clip's, not a pace to glide back from: it is never carried.
      this.carry =
        this.entryFixed || this.entryAt === undefined || rms(released) >= SILENCE_RMS ? null : { rate: this.entryRate, at: this.entryAt };
    } else if (this.state === 'stretch') {
      // Everything held comes out now: in a fixed stretch at the applied rate, else under the cap of every clip still
      // in the pipeline.
      const fixed = this.fixed !== undefined;
      const r = fixed ? this.applied : Math.min(this.applied, this.capOver(this.pNext, this.inputEnd));
      const rest = this.inputEnd - this.consumed;
      if (rest > 0) {
        const out = this.stretch.process(this.read(this.consumed, rest), Math.round(rest / r));
        this.consumed = this.inputEnd;
        if (this.joinPending) this.join(out);
        this.emitTo(out, this.consumed - this.inputLatency - r * this.outputLatency, r);
      }
      const tail = this.stretch.flush(Math.round(this.inputLatency / r + this.outputLatency), r);
      if (this.joinPending) this.join(tail);
      this.emitTo(tail, this.consumed, r);
      this.toPass();
      this.exits++;
      this.starved++;
      this.carry = fixed || this.atS === undefined ? null : { rate: r, at: this.atS };
    }
    this.complete();
    return this.reply();
  }

  /** Forgets held input and returns to pass. The counters are the voice's and carry on. */
  reset(): void {
    this.stretch.reset();
    this.state = 'pass';
    this.held = [];
    this.inputEnd = this.consumed = this.pNext = this.unreturned = 0;
    this.applied = 1;
    this.carry = null;
    this.hint = 0;
    this.engineFactor = 1;
    this.cap = DEFAULT_MAX_SPEED;
    this.fixed = undefined;
    this.done = [];
  }

  /** One block of the current state; false when it waits for input. */
  private step(): boolean {
    if (this.state === 'pass') {
      const clip = this.clipAt(this.consumed);
      if (!clip) return false;
      // A clip that states a rate other than 1 enters at once; one at rate 1 passes. Neither reads the entry rule.
      const fixed = this.fixed;
      const enter =
        fixed !== undefined
          ? Math.abs(fixed - 1) >= RATE_EPSILON
          : mayEnter({ target: Math.max(this.target(), this.carriedNow()), aheadS: this.backlogS(), clipS: clip.samples.length / SR });
      if (enter) {
        this.state = 'entering';
        this.beginEntry(fixed);
        return true;
      }
      const n = Math.min(BLOCK, this.inputEnd - this.consumed);
      this.consumed += n;
      const passed = this.read(this.pNext, n);
      if (this.carry && rms(passed) >= SILENCE_RMS) this.carry = null;
      this.emitTo(passed, this.consumed, 1);
      return true;
    }

    if (this.state === 'entering') {
      // A clip with a higher engine factor may have arrived since an auto entry began: the cap over the pre-roll window
      // is read again, and an entry rate it lowers shortens the pre-roll with it. A fixed entry keeps its clip's rate.
      if (!this.entryFixed && this.entryRate > 1) {
        const rate = Math.max(1, Math.min(this.entryRate, this.capOver(this.pNext, this.pNext + this.preRoll)));
        if (rate < this.entryRate) {
          this.entryRate = rate;
          this.preRoll = this.stretch.outputSeekLength(rate);
        }
      }
      if (this.inputEnd - this.pNext < this.preRoll) return false;
      this.stretch.outputSeek(this.read(this.pNext, this.preRoll));
      this.consumed = this.pNext + this.preRoll;
      this.applied = this.entryRate;
      this.joinPending = this.entryRate !== 1;
      this.state = 'stretch';
      this.entries++;
      return true;
    }

    this.clipAt(this.consumed);
    // A clip that states its rate plays at exactly that rate: no target, slew or cap, and (below) no exit at silence.
    const fixed = this.fixed;
    const target = fixed ?? this.target();
    const rate = fixed ?? this.slewedRate(target);
    const n = Math.round(rate * BLOCK);
    if (!(n >= 1) || this.inputEnd - this.consumed < n) return false;
    const input = this.read(this.consumed, n);
    this.applied = rate;
    this.consumed += n;
    const stretched = this.stretch.process(input, BLOCK);
    if (this.joinPending) this.join(stretched);
    this.emitTo(stretched, this.consumed - this.inputLatency - rate * this.outputLatency, rate);
    this.opts.onBlock?.(rate);
    if (fixed === undefined && rate === 1 && target === 1 && rms(input) < SILENCE_RMS) {
      this.emitTo(this.stretch.flush(this.inputLatency + this.outputLatency, 1), this.consumed, 1);
      this.toPass();
      this.carry = null;
      this.exits++;
    }
    return true;
  }

  /**
   * An entry at a rate other than 1 starts the stretcher's phase afresh: its first milliseconds are not the signal, and
   * its first sample can step against the last one released before it (a rate-1 entry copies the input and cannot). The
   * first FADE_MS fade in from the input at rate 1, then the remaining step to the last sample out is taken out over
   * the same span.
   */
  private join(out: Float32Array): void {
    this.joinPending = false;
    const n = Math.min(out.length, Math.round((SR * FADE_MS) / 1000), this.inputEnd - this.pNext);
    if (n < 1) return;
    const pass = this.read(this.pNext, n);
    for (let i = 0; i < n; i++) {
      const w = (i + 1) / (n + 1);
      out[i] = (1 - w) * pass[i] + w * out[i];
    }
    // After a real gap the listener heard silence, not the last sample out: nothing to step toward.
    if (this.entryGap) return;
    const offset = this.lastSample - out[0];
    for (let i = 0; i < n; i++) out[i] += offset * (1 - (i + 1) / (n + 1));
  }

  /** The carried rate less the glide since its flush, at least 1; 1 when there is none or no time. */
  private carriedNow(): number {
    const carry = this.carry;
    if (!carry || this.atS === undefined) return 1;
    return Math.max(1, carry.rate - this.slewPerS * Math.max(0, this.atS - carry.at));
  }

  /**
   * The entry's start rate: a fixed clip's own rate (`fixed`); else the carried rate less the glide since the flush,
   * within the cap, or 1 without a carry. Either way the entry uses up the carry.
   */
  private beginEntry(fixed: number | undefined): void {
    let rate = fixed ?? this.carriedNow();
    this.carry = null;
    if (fixed === undefined && rate > 1) {
      rate = Math.max(1, Math.min(rate, this.capOver(this.pNext, this.pNext + this.stretch.outputSeekLength(rate))));
    }
    this.entryFixed = fixed !== undefined;
    this.entryGap = this.aheadS === 0;
    this.entryRate = rate;
    this.entryAt = this.atS;
    this.preRoll = this.stretch.outputSeekLength(rate);
  }

  /** After the output has caught up with the input (pNext = what was released), the rest passes 1:1. */
  private toPass(): void {
    this.state = 'pass';
    this.applied = 1;
    this.consumed = this.pNext;
  }

  /** B: the queue's seconds at sending plus every output sample not returned before this call. */
  private backlogS(): number {
    return this.aheadS + this.unreturned / SR;
  }

  /** The block's target; never below 1. */
  private target(): number {
    return Math.max(1, blockTarget({ backlogS: this.backlogS(), hint: this.hint, engine: this.engineFactor, cap: this.cap }));
  }

  /** The auto rules' block rate: the applied rate moved toward `target` at the slew, within the cap. */
  private slewedRate(target: number): number {
    const slewed = slew(this.applied, target, this.slewSeconds);
    // The block's output stands for input from pNext on, its input runs to consumed + n: both are under the cap.
    return Math.min(this.capOver(this.pNext, this.consumed + Math.round(slewed * BLOCK)), slewed);
  }

  /**
   * The smallest of clip.cap ÷ clip.engine over the clips with input in [from, to), never below 1. It binds at once
   * when a clip with a higher factor or a lower cap enters the pipeline and holds until the output has passed it, so every
   * clip's engine × rate stays within its own cap.
   */
  private capOver(from: number, to: number): number {
    let room = Infinity;
    for (const c of this.held) {
      if (c.start < to && c.end > from && c.end > c.start) room = Math.min(room, capOf(c.clip) / c.clip.engine);
    }
    return Math.max(1, room === Infinity ? DEFAULT_MAX_SPEED : room);
  }

  /** The clip holding input position `pos`; its hint, engine, cap and fixed rate become the stream's. None: the last ones stay. */
  private clipAt(pos: number): StretchClip | undefined {
    const h = this.held.find((c) => c.start <= pos && pos < c.end);
    if (h) {
      this.hint = h.clip.hint;
      this.engineFactor = h.clip.engine;
      this.cap = capOf(h.clip);
      this.fixed = fixedOf(h.clip);
    }
    return h?.clip;
  }

  /** Input samples [from, from + n), all within held clips. */
  private read(from: number, n: number): Float32Array {
    const to = from + n;
    const held = this.held;
    let i = 0;
    while (i < held.length && held[i].end <= from) i++;
    const first = held[i];
    // The common read lies inside one clip: a view of it, no copy and no list.
    if (first && first.start < to && first.end >= to) return first.clip.samples.subarray(from - first.start, to - first.start);
    const x = new Float32Array(n);
    for (; i < held.length && held[i].start < to; i++) {
      const c = held[i];
      const a = Math.max(from, c.start);
      x.set(c.clip.samples.subarray(a - c.start, Math.min(to, c.end) - c.start), a - from);
    }
    return x;
  }

  /** Attributes `out` to clips, its samples standing for input positions from pNext up to (not including) `pTo`. */
  private emitTo(out: Float32Array, pTo: number, rate: number): void {
    const pFrom = this.pNext;
    this.pNext = pTo;
    const n = out.length;
    if (n === 0) return;
    this.lastSample = out[n - 1];
    this.unreturned += n;
    const slope = (pTo - pFrom) / n;
    const last = this.held.length - 1;
    let k = 0;
    let runFrom = 0;
    for (let o = 0; o < n; o++) {
      const p = pFrom + slope * o;
      let next = k;
      while (next < last && this.held[next].end <= p) next++;
      if (next !== k) {
        this.give(this.held[k], out.subarray(runFrom, o), rate);
        runFrom = o;
        k = next;
      }
    }
    this.give(this.held[k], out.subarray(runFrom, n), rate);
  }

  private give(h: HeldClip, samples: Float32Array, rate: number): void {
    if (samples.length === 0) return;
    h.out.push(samples);
    h.outLen += samples.length;
    h.rateSum += rate * samples.length;
    h.rateMax = Math.max(h.rateMax, rate);
  }

  /** Moves the clips whose input the output has passed to this call's reply. */
  private complete(): void {
    while (this.held.length > 0 && this.held[0].end <= this.pNext) {
      const h = this.held.shift()!;
      const samples = new Float32Array(h.outLen);
      let o = 0;
      for (const part of h.out) {
        samples.set(part, o);
        o += part.length;
      }
      const rateMean = h.outLen > 0 ? h.rateSum / h.outLen : 1;
      this.done.push({ id: h.clip.id, samples, rateMean, rateMax: h.outLen > 0 ? h.rateMax : 1 });
    }
  }

  private reply(): StretchReply {
    const clips = this.done;
    this.done = [];
    for (const c of clips) this.unreturned -= c.samples.length;
    return {
      clips,
      holding: this.held.length > 0,
      stretching: this.state !== 'pass',
      entering: this.state === 'entering',
      carrying: this.carriedNow() > 1,
      entries: this.entries,
      exits: this.exits,
      starved: this.starved,
    };
  }
}

/** A clip's cap; missing, not finite or below 1 reads as DEFAULT_MAX_SPEED. */
function capOf(clip: StretchClip): number {
  return typeof clip.cap === 'number' && Number.isFinite(clip.cap) && clip.cap >= 1 ? clip.cap : DEFAULT_MAX_SPEED;
}

/** A clip's fixed rate; none when it is absent, not finite or not above 0. */
function fixedOf(clip: StretchClip): number | undefined {
  return typeof clip.rate === 'number' && Number.isFinite(clip.rate) && clip.rate > 0 ? clip.rate : undefined;
}

function rms(x: Float32Array): number {
  let s = 0;
  for (let i = 0; i < x.length; i++) s += x[i] * x[i];
  return Math.sqrt(s / x.length);
}
