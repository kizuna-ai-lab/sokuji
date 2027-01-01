/**
 * A row's translation, handed over in stretches of any size, as the sentences MOSS is asked for one at a time: its
 * speech request takes a whole text, and one sentence is the least it can read with the right tone.
 */
import type { Ref, TextRange } from '../../lib/contract/adapter';
import type { LegName } from '../../lib/conversation/types';
import { countSkeleton } from '../../lib/segmentation/sealCursor';
import { sentenceEnds } from '../../lib/segmentation/sentenceEnd';

export interface Sentence {
  ref: Ref;
  text: string;
  /** Where `text` sits in the row's whole translation. */
  span: TextRange;
  language: string;
  home?: LegName;
  /** When its first characters were handed over, clock ms; leading spaces do not count. */
  receivedAt: number;
}

/** Whether there is anything to read. */
export const hasWords = (text: string): boolean => countSkeleton(text) > 0;

export class SentenceGatherer {
  /** The sentence that is still open. */
  private held: Sentence | null = null;
  /** The stretches `held` is made of: where each begins in its text, and when it was handed over. */
  private arrivals: Array<{ from: number; at: number }> = [];

  /** Takes the next stretch; answers the sentences it completes, in order. */
  add(next: Sentence): Sentence[] {
    const out: Sentence[] = [];
    const { held } = this;
    if (held && held.ref === next.ref && held.language === next.language && held.home === next.home && held.span[1] === next.span[0]) {
      this.arrivals.push({ from: held.text.length, at: next.receivedAt });
      this.held = { ...held, text: held.text + next.text, span: [held.span[0], next.span[1]] };
    } else {
      // Another row, language or place: what was open is as complete as it will get.
      out.push(...this.flush());
      this.held = next;
      this.arrivals = [{ from: 0, at: next.receivedAt }];
    }
    const open = this.held!;
    let from = 0;
    for (const end of sentenceEnds(open.text)) {
      // "3." may go on as "3.5".
      if (end === open.text.length && /\p{Nd}\.$/u.test(open.text)) break;
      out.push(this.part(open, from, end));
      from = end;
    }
    this.held = from >= open.text.length ? null : this.part(open, from, open.text.length);
    // The stretches that ended before what is still open are done with.
    this.arrivals = this.arrivals
      .filter((_, i, all) => i === all.length - 1 || all[i + 1].from > from)
      .map((a) => ({ from: Math.max(0, a.from - from), at: a.at }));
    return out;
  }

  /** What is still open, as a sentence: the row, or this stretch of it, has ended. */
  flush(): Sentence[] {
    const { held } = this;
    this.held = null;
    return held ? [this.part(held, 0, held.text.length)] : [];
  }

  /** Whether a sentence has begun and not ended. Spaces alone begin none. */
  isOpen(): boolean {
    if (this.held && this.held.text.trim() === '') this.held = null;
    return this.held !== null;
  }

  private part(s: Sentence, from: number, to: number): Sentence {
    const last = to === s.text.length;
    const text = s.text.slice(from, to);
    const first = from + text.length - text.trimStart().length;
    const receivedAt = this.arrivals.reduce((at, a) => (a.from <= first ? a.at : at), s.receivedAt);
    return { ...s, text, span: [s.span[0] + from, last ? s.span[1] : s.span[0] + to], receivedAt };
  }
}
