/**
 * What became of each reviewed sentence's speech (`reviewSpeech`), for the mark its row keeps. A sentence the user
 * sent is queued until every clip of it has played out; one that lost a piece never reads as played in full.
 */
import { parseClipKey } from '../audio/clipKey';
import type { ClipReport } from '../audio/speed/stage';
import type { Clock } from '../contract/clock';
import type { LegName, SegmentId } from '../conversation/types';

/** `unsent`: none of it played, nor will. `partial`: sent, but a piece of it did not play. */
export type SpeechOutcome = 'queued' | 'played' | 'partial' | 'unsent';

/** A sentence still being spoken gets its next clip within this of the last one's end: short of it, the row would flicker. */
export const PLAYED_GRACE_MS = 1_000;

interface Sent {
  id: SegmentId;
  /** Clips handed to playback that it has not reported queued yet. */
  unreported: number;
  /** When its first clip starts and its last one ends, on the run's clock. */
  startAt: number | null;
  endAt: number;
  /** A piece of it, or one that may be its own, was dropped. */
  lost: boolean;
  cancel: (() => void) | null;
}

export class SpeechOutcomes {
  private readonly sent = new Map<string, Sent>();
  private readonly said = new Map<SegmentId, SpeechOutcome>();
  /** Per leg, whose the clips without a ref are, in the order they were queued: their keys name no sentence. */
  private readonly unnamed = new Map<LegName, string[]>();

  constructor(
    private readonly clock: Pick<Clock, 'now' | 'setTimeout'>,
    private readonly publish: (id: SegmentId, outcome: SpeechOutcome) => void,
  ) {}

  /**
   * A clip of the sentence `leg:ref` goes to playback. Call before it does: playback may report it at once.
   * `named`: the clip carries its ref.
   */
  queued(leg: LegName, ref: number, idOf: () => SegmentId | undefined, named: boolean): void {
    const key = `${leg}:${ref}`;
    let sent = this.sent.get(key);
    if (!sent) {
      const id = idOf();
      if (id === undefined) return;
      // Speech of it dropped before now is a piece the rest will miss.
      sent = { id, unreported: 0, startAt: null, endAt: 0, lost: this.said.get(id) === 'unsent', cancel: null };
      this.sent.set(key, sent);
    }
    sent.unreported += 1;
    sent.cancel?.();
    sent.cancel = null;
    if (!named) this.unnamed.set(leg, [...(this.unnamed.get(leg) ?? []), key]);
    this.say(sent.id, 'queued');
  }

  /** Playback queued a clip in the speaker's voice: when it ends is known. */
  report(r: Pick<ClipReport, 'voice' | 'key' | 'outS' | 'endAt'>): void {
    if (r.voice !== 'speaker') return;
    const { leg, ref } = parseClipKey(r.key);
    const key = ref === undefined ? this.unnamed.get(leg)?.shift() : `${leg}:${ref}`;
    const sent = key === undefined ? undefined : this.sent.get(key);
    if (!sent) return;
    sent.unreported = Math.max(0, sent.unreported - 1);
    sent.startAt ??= r.endAt - r.outS * 1000;
    sent.endAt = Math.max(sent.endAt, r.endAt);
    sent.cancel?.();
    sent.cancel = null;
    if (sent.unreported > 0) return;
    sent.cancel = this.clock.setTimeout(() => {
      sent.cancel = null;
      this.say(sent.id, sent.lost ? 'partial' : 'played');
    }, Math.max(0, sent.endAt - this.clock.now()) + PLAYED_GRACE_MS);
  }

  /** Speech of the sentence was dropped. One already sent lost a piece; the rest of it still plays. */
  dropped(leg: LegName, ref: number, id: SegmentId | undefined): void {
    const sent = this.sent.get(`${leg}:${ref}`);
    if (sent) this.lostPiece(leg, ref);
    else if (id !== undefined && this.said.get(id) !== 'played' && this.said.get(id) !== 'partial') this.say(id, 'unsent');
  }

  /** Speech that may be a piece of the sentence was dropped: one that was sent did not play in full. */
  lostPiece(leg: LegName, ref: number): void {
    const sent = this.sent.get(`${leg}:${ref}`);
    if (!sent) return;
    sent.lost = true;
    if (this.said.get(sent.id) === 'played') this.say(sent.id, 'partial');
  }

  /** Playback was cleared: what had not played out never will. */
  cut(): void {
    const now = this.clock.now();
    for (const sent of this.sent.values()) {
      sent.cancel?.();
      sent.cancel = null;
      if (this.said.get(sent.id) !== 'queued') continue;
      const began = sent.startAt !== null && sent.startAt < now;
      const ended = began && sent.unreported === 0 && sent.endAt <= now;
      this.say(sent.id, ended && !sent.lost ? 'played' : began ? 'partial' : 'unsent');
    }
    this.sent.clear();
    this.unnamed.clear();
  }

  private say(id: SegmentId, outcome: SpeechOutcome): void {
    if (this.said.get(id) === outcome) return;
    this.said.set(id, outcome);
    this.publish(id, outcome);
  }
}
