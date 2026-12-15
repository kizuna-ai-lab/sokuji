// src/lib/view/textTransition.ts
//
// Helpers for calm Draft → Final subtitle transitions: find the shared prefix
// between a quick draft and its finalized replacement so unchanged leading
// words stay visually anchored while only the refined suffix morphs into focus.

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const BOUNDARY_CHAR = /[\s,.;:!?、。！？「」『』()（）\-—–]/;

/**
 * Length of the longest word-safe shared prefix between `prev` and `next`.
 * For space-delimited scripts (Vietnamese, English, …) snaps back to a word/punctuation
 * boundary so a word is never split mid-syllable; for CJK scripts keeps the character
 * boundary. Returns 0 when the match is too short (< 2 chars) or covers the entire `next` string.
 */
export function commonWordPrefix(prev: string, next: string): number {
  if (!prev || !next || prev === next) return 0;
  const limit = Math.min(prev.length, next.length);
  let i = 0;
  while (i < limit && prev[i] === next[i]) i += 1;
  if (i < 2) return 0;
  if (i >= next.length) return 0;

  // If the split falls right at a boundary or in CJK text, keep it as-is.
  const prevCh = next[i - 1];
  const nextCh = next[i];
  if (BOUNDARY_CHAR.test(prevCh) || BOUNDARY_CHAR.test(nextCh) || CJK_CHAR.test(prevCh) || CJK_CHAR.test(nextCh)) {
    return i;
  }

  // Otherwise snap back to the last word/punctuation boundary so we never split a Latin/Vietnamese word.
  let cut = i;
  while (cut > 0 && !BOUNDARY_CHAR.test(next[cut - 1]) && !CJK_CHAR.test(next[cut - 1])) {
    cut -= 1;
  }
  return cut >= 2 ? cut : 0;
}
