/**
 * What became of each reviewed sentence's speech (`reviewSpeech`), for the mark its row keeps. A sentence the user
 * sent is queued until playback says every clip of it ended; one that lost a piece never reads as played in full.
 */
import { parseClipKey, type ClipKey } from '../audio/clipKey';
import type { ClipEnd } from '../audio/clipQueue';
import type { Clock } from '../contract/clock';
import type { LegName, SegmentId } from '../conversation/types';

/** `unsent`: none of it played, nor will. `partial`: sent, but a piece of it did not play. */
export type SpeechOutcome = 'queued' | 'played' | 'partial' | 'unsent';

/** A sentence still being spoken gets its next clip within this of the last one's end: short of it, the row would flicker. */
export const PLAYED_GRACE_MS = 1_000;

interface Sent {
  id: SegmentId;
  /** Clips handed to playback that have not ended yet. */
  pending: number;
  /** Some of it was heard. */
  heard: boolean;
  /** A piece of it, or one that may be its own, was dropped. */
  lost: boolean;
  cancel: (() => void) | null;
}

export class SpeechOutcomes {
  private readonly sent = new Map<string, Sent>();
  private readonly said = new Map<SegmentId, SpeechOutcome>();
  /** Whose the clips without a ref are, as their keys name no sentence; `after`: the earlier one it may be the end of. */
  private readonly unnamed = new Map<ClipKey, { key: string; leg: LegName; after: number | null }>();
  /** Sentences not sent yet that may miss a piece already. */
  private readonly lostEarly = new Set<string>();
  /** Sentences whose speech was dropped before they had a row to say so in. */
  private readonly unsentEarly = new Set<string>();
  /** Sentences whose end may be among the clips that wait for an owner: not played in full until those are given one. */
  private readonly tails = new Set<string>();

  constructor(
    private readonly clock: Pick<Clock, 'setTimeout'>,
    private readonly publish: (id: SegmentId, outcome: SpeechOutcome) => void,
  ) {}

  /**
   * A clip of the sentence `leg:ref` goes to playback. Call before it does: playback may end it at once.
   * `unnamed`: the key of a clip that carries no ref; `after`: the sentence before, when it may be the end of that one.
   */
  queued(leg: LegName, ref: number, idOf: () => SegmentId | undefined, unnamed?: ClipKey, after: number | null = null): void {
    const key = `${leg}:${ref}`;
    if (unnamed !== undefined) this.unnamed.set(unnamed, { key, leg, after });
    let sent = this.sent.get(key);
    if (!sent) {
      const id = idOf();
      if (id === undefined) return;
      // Speech of it dropped before now is a piece the rest will miss.
      sent = { id, pending: 0, heard: false, lost: this.lostEarly.delete(key) || this.said.get(id) === 'unsent', cancel: null };
      this.sent.set(key, sent);
    }
    sent.pending += 1;
    this.unarm(sent);
    this.say(sent.id, 'queued');
  }

  /** Playback is done with a clip in `voice`. */
  ended(voice: LegName, clip: ClipKey, how: ClipEnd): void {
    if (voice !== 'speaker') return;
    const { leg, ref } = parseClipKey(clip);
    const unnamed = this.unnamed.get(clip);
    this.unnamed.delete(clip);
    if (unnamed && unnamed.after !== null && how !== 'played') this.lostPiece(unnamed.leg, unnamed.after);
    const key = ref === undefined ? unnamed?.key : `${leg}:${ref}`;
    const sent = key === undefined ? undefined : this.sent.get(key);
    if (key === undefined || !sent || sent.pending === 0) return;
    sent.pending -= 1;
    if (how !== 'dropped') sent.heard = true;
    if (how !== 'played') sent.lost = true;
    if (sent.pending > 0) return;
    // Stopped, not run out: no next clip to wait for.
    if (how !== 'played') this.settle(sent);
    else this.arm(key, sent);
  }

  /** Whether clips that may be the end of the sentence wait for an owner. Ones already played keep their mark. */
  tail(leg: LegName, ref: number, waiting: boolean): void {
    const key = `${leg}:${ref}`;
    if (waiting) {
      this.tails.add(key);
      return;
    }
    if (!this.tails.delete(key)) return;
    const sent = this.sent.get(key);
    if (sent && sent.pending === 0 && !sent.cancel && this.said.get(sent.id) === 'queued') this.settle(sent);
  }

  /** Speech of the sentence was dropped. One already sent lost a piece; the rest of it still plays. */
  dropped(leg: LegName, ref: number, id: SegmentId | undefined): void {
    const sent = this.sent.get(`${leg}:${ref}`);
    if (sent) this.lostPiece(leg, ref);
    else if (id === undefined) this.unsentEarly.add(`${leg}:${ref}`);
    else if (this.said.get(id) !== 'played' && this.said.get(id) !== 'partial') this.say(id, 'unsent');
  }

  /** The sentence has a row now: speech of it dropped before that is said there. */
  opened(leg: LegName, ref: number, idOf: () => SegmentId | undefined): void {
    if (this.unsentEarly.delete(`${leg}:${ref}`)) this.dropped(leg, ref, idOf());
  }

  /** Speech that may be a piece of the sentence was dropped: once sent, it does not play in full. */
  lostPiece(leg: LegName, ref: number): void {
    const key = `${leg}:${ref}`;
    const sent = this.sent.get(key);
    if (!sent) {
      this.lostEarly.add(key);
      return;
    }
    sent.lost = true;
    if (this.said.get(sent.id) === 'played') this.say(sent.id, 'partial');
  }

  /** The run ends, after playback was cleared: nothing more comes, so every sentence gets its last mark now. */
  close(): void {
    for (const { leg, after } of this.unnamed.values()) if (after !== null) this.lostPiece(leg, after);
    for (const sent of this.sent.values()) {
      this.unarm(sent);
      if (sent.pending > 0) sent.lost = true;
      if (this.said.get(sent.id) === 'queued') this.settle(sent);
    }
    this.sent.clear();
    this.unnamed.clear();
    this.lostEarly.clear();
    this.unsentEarly.clear();
    this.tails.clear();
  }

  private arm(key: string, sent: Sent): void {
    this.unarm(sent);
    sent.cancel = this.clock.setTimeout(() => {
      sent.cancel = null;
      if (!this.tails.has(key)) this.settle(sent);
    }, PLAYED_GRACE_MS);
  }

  private unarm(sent: Sent): void {
    sent.cancel?.();
    sent.cancel = null;
  }

  private settle(sent: Sent): void {
    this.unarm(sent);
    this.say(sent.id, !sent.lost ? 'played' : sent.heard ? 'partial' : 'unsent');
  }

  private say(id: SegmentId, outcome: SpeechOutcome): void {
    if (this.said.get(id) === outcome) return;
    this.said.set(id, outcome);
    this.publish(id, outcome);
  }
}
