/** When a local recognizer's utterance was heard, shared out over its text: Local Inference's and Local Native's. */
import type { Heard, HeardPiece } from '../../contract/adapter';

const CJK_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const LETTER_RE = /[\p{L}\p{N}]/u;
/** A Latin letter or digit, against a CJK character's syllable: about a third of one. */
const LETTER_WEIGHT = 1 / 3;

/**
 * How long a character takes to say, against a CJK character's syllable: an
 * offline recognizer gives an utterance's span and no word times, so its text
 * shares the span by this. Punctuation and spaces take no time.
 */
function weightOf(ch: string): number {
  if (CJK_RE.test(ch)) return 1;
  return LETTER_RE.test(ch) ? LETTER_WEIGHT : 0;
}
export function weightOfText(text: string): number {
  let total = 0;
  for (const ch of text) total += weightOf(ch);
  return total;
}
/** The weight of `text`'s first `letters` letters and digits: what seals before the final already took of its span. */
export function weightOfLetters(text: string, letters: number): number {
  let total = 0;
  let seen = 0;
  for (const ch of text) {
    if (seen >= letters) break;
    if (!LETTER_RE.test(ch)) continue;
    total += weightOf(ch);
    seen++;
  }
  return total;
}

/** An utterance heard from `startAt` to `endAt` on the run's clock: `total` its text's weight, `taken` what earlier chunks of it have had. */
export interface HeardSpan { startAt: number; endAt: number; total: number; taken: number }

/** When each letter of `text` was heard: its share of the span after what earlier chunks took. None for a span with no letters. */
export function heardIn(text: string, span: HeardSpan): Heard | undefined {
  // Nothing left of it: the cut started over and seals again what it had sealed, which has its times already.
  if (!(span.total > 0) || span.taken >= span.total) return undefined;
  const per = (span.endAt - span.startAt) / span.total;
  const timeAt = (weight: number) => span.startAt + Math.min(weight, span.total) * per;
  const pieces: HeardPiece[] = [];
  let at = 0;
  for (const ch of text) {
    const weight = weightOf(ch);
    if (weight > 0) {
      pieces.push({ at, len: ch.length, startAt: timeAt(span.taken), endAt: timeAt(span.taken + weight) });
      span.taken += weight;
    }
    at += ch.length;
  }
  return pieces.length > 0 ? { pieces, stableLen: text.length } : undefined;
}
