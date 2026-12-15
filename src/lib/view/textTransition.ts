// src/lib/view/textTransition.ts
//
// Helpers for calm Draft → Final subtitle transitions: find the shared prefix
// between a quick draft and its finalized replacement so unchanged leading
// words stay visually anchored while only the refined suffix morphs into focus.

const CJK_CHAR = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const BOUNDARY_CHAR = /[\s,.;:!?、。！？「」『』()（）\-—–]/u;

/** UTF-16 start index of the full code point immediately before `end` (stepping back 2 for a surrogate pair). */
function prevCharStart(str: string, end: number): number {
  if (end >= 2) {
    const low = str.charCodeAt(end - 1);
    const high = str.charCodeAt(end - 2);
    if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) {
      return end - 2;
    }
  }
  return end - 1;
}

/** Full Unicode character (one code point, 1 or 2 UTF-16 code units) starting at `start`. */
function charAt(str: string, start: number): string {
  return String.fromCodePoint(str.codePointAt(start)!);
}

/**
 * UTF-16 length of the longest word-safe shared prefix between `prev` and `next`.
 * For space-delimited scripts (Vietnamese, English, …) snaps back to a word/punctuation
 * boundary so a word is never split mid-syllable; for CJK scripts keeps the character
 * boundary. Returns 0 when the match is too short (< 2 code points) or covers the entire `next` string.
 */
export function commonWordPrefix(prev: string, next: string): number {
  if (!prev || !next || prev === next) return 0;
  const limit = Math.min(prev.length, next.length);
  let i = 0;
  let count = 0;
  while (i < limit) {
    const cpPrev = prev.codePointAt(i)!;
    const cpNext = next.codePointAt(i)!;
    if (cpPrev !== cpNext) break;
    i += cpPrev > 0xffff ? 2 : 1;
    count += 1;
  }
  if (count < 2) return 0;
  if (i >= next.length) return 0;

  // If the split falls right at a boundary or in CJK text, keep it as-is.
  const prevCh = charAt(next, prevCharStart(next, i));
  const nextCh = charAt(next, i);
  if (BOUNDARY_CHAR.test(prevCh) || BOUNDARY_CHAR.test(nextCh) || CJK_CHAR.test(prevCh) || CJK_CHAR.test(nextCh)) {
    return i;
  }

  // Otherwise snap back to the last word/punctuation boundary so we never split a Latin/Vietnamese word.
  let cut = i;
  let cutCount = count;
  while (cut > 0) {
    const prevStart = prevCharStart(next, cut);
    const ch = charAt(next, prevStart);
    if (BOUNDARY_CHAR.test(ch) || CJK_CHAR.test(ch)) break;
    cut = prevStart;
    cutCount -= 1;
  }
  return cutCount >= 2 ? cut : 0;
}
