/**
 * The audio-and-marks output (spec C1, C2): the turn detector's trace as the input audio, relayed once and in
 * order, with `start`, `confirm`, `end` and `cancel` marks between its samples. The consumer (Voxtral 4B, Local Native)
 * runs on the relay's order alone: it never waits on a clock.
 *
 * Where the marks sit:
 * - `end` and `cancel` are exact: after the last sample before the boundary, before the first one after it. A
 *   boundary inside a frame splits that frame's raw input at round(x · 1.5) on the grid (768 samples per 512-sample
 *   frame at 24 kHz).
 * - `start` is placed at the frame that detected the turn, not at the pre-padded `open.at`: right before that
 *   frame's audio. The pre-pad span was relayed before it, as the consumer's own pre-roll; the relay never holds
 *   audio back for it.
 * - `confirm` follows the frame that made the segment count (flushed first), once per segment.
 * - A continuation after a cap (an open at the preceding close's end) is `end` then `start` at the cut.
 * - With `cutBack`, a cap cut back at a pause (the detector's `capAtPause`) lies before audio already sent. Its `end`
 *   goes where the audio sent so far ends (the held frame flushed first) and says in `back` how many 16 kHz samples
 *   before it the cut is: the consumer, which holds the open segment, cuts there. A consumer that ignored `back` would
 *   cut where the cap fell, as without `cutBack`.
 *
 * A frame is traced before what it decided, in the same synchronous call. So the relay holds only the latest
 * frame's raw until the next event, and also flushes it in a microtask: a frame's audio never waits for later audio.
 */
import type { TurnTrace } from './turn-detector-protocol';

export type RelayOutput =
  | { type: 'audio'; pcm: Int16Array }
  | { type: 'mark'; event: 'start' | 'confirm' | 'end' | 'cancel'; back?: number };

type Frame = Extract<TurnTrace, { kind: 'frame' }>;

export class MarksRelay {
  private held: Frame | null = null;
  /** Where the audio sent so far ends, on the 16 kHz timeline. */
  private sent = 0;
  /** The `to` of the close traced just before this event, if the previous event was a close. */
  private lastCloseTo: number | null = null;
  /** The press open in this view: a cancel names it, or is stale. */
  private openPress: number | null = null;
  /**
   * The press released last, until anything opens after it: a cancel that names it came after its `end` mark, so the
   * consumer is told too (it may still be finishing that press, and the press's result must not be published).
   */
  private lastClosedPress: number | null = null;
  private stopped = false;

  /** `cutBack`: the consumer holds the open segment and reads `back`; without it a cap's `end` is where it always was. */
  constructor(
    private readonly post: (o: RelayOutput) => void,
    private readonly options: { cutBack?: boolean } = {},
  ) {}

  /** The leg stopped: what is held is dropped, and nothing more is relayed, including the flush a microtask has queued. */
  stop(): void {
    this.stopped = true;
    this.held = null;
  }

  trace(e: TurnTrace): void {
    if (this.stopped) return;
    const prevCloseTo = this.lastCloseTo;
    this.lastCloseTo = null;
    switch (e.kind) {
      case 'frame':
        this.flush();
        this.held = e;
        queueMicrotask(() => this.flush());
        return;
      case 'open': {
        const continuation = prevCloseTo === e.at;
        const detecting = !continuation && this.held !== null && e.at < this.held.to;
        if (!continuation && !detecting) this.flush();
        this.mark('start');
        if (detecting) this.flush();
        this.openPress = e.press ?? null;
        this.lastClosedPress = null;
        return;
      }
      case 'confirm':
        this.flush();
        this.mark('confirm');
        return;
      case 'close':
        if (e.endedBy === 'cap' && this.options.cutBack && this.before(e.to)) this.cutBack(e.to);
        else this.boundary(e.to, 'end');
        this.lastClosedPress = e.press ?? null;
        this.openPress = null;
        this.lastCloseTo = e.to;
        return;
      case 'drop':
        this.boundary(e.to, 'cancel');
        this.openPress = null;
        return;
      case 'cancel':
        this.flush();
        if (this.openPress === e.press) {
          this.mark('cancel');
          this.openPress = null;
        } else if (this.lastClosedPress === e.press) {
          this.mark('cancel');
          this.lastClosedPress = null;
        }
        return;
      case 'drained':
        this.flush();
        return;
    }
  }

  /** A mark at 16 kHz position `x`, after every sample before it and before every sample after it. */
  private boundary(x: number, event: 'end' | 'cancel'): void {
    const h = this.held;
    if (h && x > h.from && x < h.to) {
      const at = Math.min(h.raw.length, Math.max(0, Math.round(((x - h.from) * h.raw.length) / (h.to - h.from))));
      if (at > 0) this.post({ type: 'audio', pcm: h.raw.subarray(0, at) });
      this.sent = x;
      this.held = { ...h, from: x, raw: h.raw.subarray(at) };
    } else if (h && x >= h.to) {
      this.flush();
    }
    this.mark(event);
  }

  /** Whether 16 kHz position `x` lies before the held frame, or with nothing held before the audio already sent. */
  private before(x: number): boolean {
    return this.held ? x <= this.held.from : x < this.sent;
  }

  /** A cap cut at `x`, before audio already sent: everything held goes out, then `end` with how far back `x` lies. */
  private cutBack(x: number): void {
    this.flush();
    this.post({ type: 'mark', event: 'end', back: this.sent - x });
  }

  private mark(event: 'start' | 'confirm' | 'end' | 'cancel'): void {
    this.post({ type: 'mark', event });
  }

  private flush(): void {
    const h = this.held;
    this.held = null;
    if (!h) return;
    this.sent = h.to;
    if (h.raw.length > 0) this.post({ type: 'audio', pcm: h.raw });
  }
}
