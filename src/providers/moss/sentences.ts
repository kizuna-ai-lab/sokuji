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
}

/** Whether there is anything to read. */
export const hasWords = (text: string): boolean => countSkeleton(text) > 0;

export class SentenceGatherer {
  /** The sentence that is still open. */
  private held: Sentence | null = null;

  /** Takes the next stretch; answers the sentences it completes, in order. */
  add(next: Sentence): Sentence[] {
    const out: Sentence[] = [];
    const { held } = this;
    if (held && held.ref === next.ref && held.language === next.language && held.home === next.home && held.span[1] === next.span[0]) {
      this.held = { ...held, text: held.text + next.text, span: [held.span[0], next.span[1]] };
    } else {
      // Another row, language or place: what was open is as complete as it will get.
      out.push(...this.flush());
      this.held = next;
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
    return out;
  }

  /** What is still open, as a sentence: the row, or this stretch of it, has ended. */
  flush(): Sentence[] {
    const { held } = this;
    this.held = null;
    return held ? [held] : [];
  }

  /** Whether a sentence has begun and not ended. Spaces alone begin none. */
  isOpen(): boolean {
    if (this.held && this.held.text.trim() === '') this.held = null;
    return this.held !== null;
  }

  private part(s: Sentence, from: number, to: number): Sentence {
    const last = to === s.text.length;
    return { ...s, text: s.text.slice(from, to), span: [s.span[0] + from, last ? s.span[1] : s.span[0] + to] };
  }
}
