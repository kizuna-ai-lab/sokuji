/**
 * Turns Gemini's interim and final transcriptions into source segments.
 *
 * Measured behaviour this absorbs: interims restart for each stretch of speech and repeat about a word of the
 * previous stretch (or do not restart at all); one final may cover several stretches, or only the last of them, or
 * only the first sentence of what the interims showed; a final may come after the next stretch's interims are shown;
 * and a final sometimes never comes, in which case the segment is closed after a stall and a late final that repeats
 * it is dropped, or cut to what it adds.
 *
 * A final is lined up against the shown text word by word (character by character in scripts written without spaces
 * between words: Chinese, Japanese, Thai, Lao, Khmer and Burmese, a combining mark going with the character before
 * it), compared without punctuation, spacing and case, so a word revised, dropped or added does not hide what it
 * covers; what it does not cover is kept around it in the shown text's own spelling. A final is for the stretches up
 * to the one its last matched word is in: the later stretches are left open, as the next segment, unless the final
 * ends with words of its own, which may say them again.
 */
import type { AdapterEvents } from '../../lib/contract/adapter';
import type { Clock } from '../../lib/contract/clock';
import { appLanguageOf } from './languages';

/** How long after a stretch of speech ends the segment is closed when no final has come. */
export const FINAL_STALL_MS = 3_000;
/** Shown text a final does not cover is kept only from this size: 2 words, or 4 characters of an unspaced script. */
const MIN_KEPT_WORDS = 2;
/** Shown text after a final's last word, with no sentence end there, is kept only from this size: 4 words, or 8 characters of an unspaced script. */
const LONG_TAIL_WORDS = 4;
/** What a character of an unspaced script counts for against those sizes: half a word. */
const UNSPACED_CHARS_PER_WORD = 2;
/** A line-up of a final against the shown text is trusted when at least this share of the tokens it spans match, on each side. */
const MIN_MATCHED_SHARE = 0.5;
/** A text repeats an earlier one when at least this share of the earlier one's tokens come back, in order, at its start. */
const REPEAT_SHARE = 0.75;
/** A repeat may hold this many words of its own between two that line up, beyond those standing for the earlier words (fillers). */
const MAX_INSERTED = 2;
/** Past this many cells (tokens by tokens) nothing is lined up: a final then replaces the shown text whole. */
const MAX_ALIGN_CELLS = 500_000;

export interface RefCounter { next: number }

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF]/u;
/** Besides CJK, the scripts written without spaces between words. */
const UNSPACED_SCRIPTS = /[\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const MARK = /\p{M}/u;
/** A character of no script of its own: it takes the script of the text around it. */
const SCRIPTLESS = /[\p{Script=Common}\p{Script=Inherited}]/u;
const SKIPPED = /[\s\p{P}\p{S}]/u;
const LEADING_SKIPPED = /^[\s\p{P}\p{S}]+/u;
/** A sentence ends here: `.`, `?`, `!`, `。`, Khmer `។`, Burmese `။` and the like, then closing brackets or quotes, then space. */
const SENTENCE_END = /[.?!。？！．…‼⁇⁈⁉؟।។။][\p{Pe}\p{Pf}"']*\s*$/u;

/** A character of an unspaced script (CJK, Thai, Lao, Khmer, Burmese): matched on its own, as a word is elsewhere. */
function isUnspaced(ch: string): boolean {
  return CJK.test(ch) || UNSPACED_SCRIPTS.test(ch);
}

function normalizeChar(ch: string): string {
  return SKIPPED.test(ch) ? '' : ch.toLowerCase();
}

function normalize(s: string): string {
  let out = '';
  for (const ch of s) out += normalizeChar(ch);
  return out;
}

export function joinText(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  const chars = Array.from(a);
  const last = chars[chars.length - 1];
  const first = Array.from(b)[0];
  return CJK.test(last) || CJK.test(first) ? a + b : `${a} ${b}`;
}

/**
 * `text` ends in a script written without spaces: its last character of a script of its own is one. A character of
 * none (`ー`, a digit, a combining accent) takes the script of the text before it.
 */
function endsUnspaced(text: string): boolean {
  const chars = Array.from(text);
  for (let i = chars.length - 1; i >= 0; i--) {
    const ch = chars[i];
    if (SKIPPED.test(ch)) continue;
    if (isUnspaced(ch)) return true;
    if (!SCRIPTLESS.test(ch)) return false;
  }
  return false;
}

/**
 * Removes from the start of `next` the longest run of tokens (`tokensOf`) that repeats the end of `shown`: up to 3
 * when `shown` ends in a script written with spaces, or from 6 down to 2 when it ends in one written without them,
 * whatever spaces it has before. A word ends where the script changes as well as at a space, so `用API` ends in the
 * word `API`; a word is never matched against part of another (`Go` and `Good`). After an unspaced script a lone
 * repeated token counts only when it is a word (a number, a Latin term), never one character. A token holds its
 * marks, so a cut never leaves one at the start of what remains.
 */
export function dropOverlap(shown: string, next: string): string {
  const a = tokensOf(shown);
  const b = tokensOf(next);
  const unspaced = endsUnspaced(shown);
  for (let k = Math.min(unspaced ? 6 : 3, a.length, b.length); k >= 1; k--) {
    const tail = a.slice(-k);
    if (k === 1 && unspaced && tail[0].unspaced) break;
    if (tail.every((token, i) => token.norm === b[i].norm)) return cutPrefix(next, tail.map((token) => token.norm).join('')) ?? next;
  }
  return next;
}

/** `text` without its leading `prefix` (compared without punctuation, spacing and case), or null when it does not start with it. */
function cutPrefix(text: string, prefix: string): string | null {
  const want = normalize(prefix);
  if (!want || !normalize(text).startsWith(want)) return null;
  let seen = 0;
  let at = 0;
  for (const ch of text) {
    at += ch.length;
    seen += normalizeChar(ch).length;
    if (seen >= want.length) break;
  }
  return text.slice(at).replace(LEADING_SKIPPED, '');
}

/** A word of a text, or one character of an unspaced script with its marks: its normal form, and where it begins in the text. */
interface Token {
  norm: string;
  start: number;
  unspaced: boolean;
}

/**
 * A text's words and characters of unspaced scripts, in order. A combining mark goes with the token before it (a Thai
 * tone mark, a Khmer or Burmese vowel sign); punctuation and symbols count for nothing.
 */
function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  // The token being read: a word, or a character of an unspaced script whose marks may follow.
  let token: Token | null = null;
  let at = 0;
  for (const ch of text) {
    const start = at;
    at += ch.length;
    if (token !== null && MARK.test(ch)) {
      token.norm += normalizeChar(ch);
      continue;
    }
    const unspaced = isUnspaced(ch);
    const space = /\s/u.test(ch);
    // A word ends at a space or an unspaced character; a character of an unspaced script, at anything but a mark.
    if (token !== null && (unspaced || space || token.unspaced)) {
      if (token.norm) tokens.push(token);
      token = null;
    }
    if (unspaced) {
      if (!SKIPPED.test(ch)) token = { norm: ch.toLowerCase(), start, unspaced: true };
    } else if (!space) {
      token ??= { norm: '', start, unspaced: false };
      token.norm += normalizeChar(ch);
    }
  }
  if (token !== null && token.norm) tokens.push(token);
  return tokens;
}

/** The size of `tokens[from..to)` in words, a character of an unspaced script counting as half of one. */
function sizeOf(tokens: readonly Token[], from = 0, to = tokens.length): number {
  let size = 0;
  for (let i = from; i < to; i++) size += tokens[i].unspaced ? 1 / UNSPACED_CHARS_PER_WORD : 1;
  return size;
}

/** Matched tokens as `[index in a, index in b]`, in order. */
type Pairs = Array<[number, number]>;

/**
 * The most tokens `a` and `b` share in order (by normal form), as pairs, each as early in `b` as such a line-up
 * allows; null when too large to line up.
 */
function alignEarly(a: readonly Token[], b: readonly Token[]): Pairs | null {
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_ALIGN_CELLS) return null;
  const w = m + 1;
  // `rest[i * w + j]`: how many tokens `a[i..]` and `b[j..]` share in order.
  const rest = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      rest[i * w + j] = a[i].norm === b[j].norm ? rest[(i + 1) * w + j + 1] + 1 : Math.max(rest[(i + 1) * w + j], rest[i * w + j + 1]);
    }
  }
  const pairs: Pairs = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].norm === b[j].norm) pairs.push([i++, j++]);
    else if (rest[(i + 1) * w + j] >= rest[i * w + j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** As `alignEarly`, against `b` from token `from` on; the pairs index the whole of `b`. */
function alignEarlyFrom(a: readonly Token[], b: readonly Token[], from: number): Pairs | null {
  const pairs = alignEarly(a, b.slice(from));
  return pairs && pairs.map(([i, j]): [number, number] => [i, j + from]);
}

/** As `alignEarly`, each pair as late in `b` as such a line-up allows. */
function alignLate(a: readonly Token[], b: readonly Token[]): Pairs | null {
  const pairs = alignEarly([...a].reverse(), [...b].reverse());
  return pairs && pairs.reverse().map(([i, j]): [number, number] => [a.length - 1 - i, b.length - 1 - j]);
}

/** Whether a line-up is to be trusted: some tokens match, and most of those it spans, on each side. */
function trusted(pairs: Pairs | null): pairs is Pairs {
  if (!pairs || pairs.length === 0) return false;
  const [aFirst, bFirst] = pairs[0];
  const [aLast, bLast] = pairs[pairs.length - 1];
  return pairs.length >= MIN_MATCHED_SHARE * (aLast - aFirst + 1) && pairs.length >= MIN_MATCHED_SHARE * (bLast - bFirst + 1);
}

/**
 * Where `text` goes on past a repeat, at its start, of `earlier`, matched as a final is (a word revised, dropped or
 * added): the offset of what follows the repeat (`text.length` when nothing does), or null when it does not begin so.
 */
function repeatEnd(earlier: string, text: string): number | null {
  const was = tokensOf(earlier);
  const now = tokensOf(text);
  if (was.length === 0 || now.length < Math.ceil(was.length * REPEAT_SHARE)) return null;
  const pairs = alignEarly(was, now);
  if (!pairs || pairs.length < was.length * REPEAT_SHARE) return null;
  const first = pairs[0][1];
  const last = pairs[pairs.length - 1][1];
  // It begins with the repeat (a word of its own before it at most) and says little else in between.
  if (sizeOf(now, 0, first) >= MIN_KEPT_WORDS || pairs.length < (last - first + 1) * REPEAT_SHARE) return null;
  return last + 1 < now.length ? now[last + 1].start : text.length;
}

/**
 * Where in `text` what follows its repeat of `earlier` begins: after the repeat (`repeatEnd`), or, when it says
 * `earlier` again too loosely for that (a word of it revised or dropped), after its line-up with `earlier`
 * (`lineUpEnd`) over as many of its first tokens as `earlier` has. Only when too few line up there, a filler or
 * two inside the repeat may have pushed `earlier`'s words out: the line-up then looks over twice as many, up to
 * its first gap that is no filler (`fillersOnly`), and must hold most of the tokens it spans. Null when it does
 * not say `earlier` again.
 */
function afterRepeat(earlier: string, text: string): number | null {
  const end = repeatEnd(earlier, text);
  if (end !== null) return end;
  const was = tokensOf(earlier);
  const now = tokensOf(text);
  if (was.length === 0) return null;
  const near = lineUpEnd(text, was, now, alignEarly(was, now.slice(0, was.length)), false);
  if (near !== null) return near;
  const wide = alignEarly(was, now.slice(0, 2 * was.length));
  const pairs = wide && fillersOnly(earlier, was, text, now, wide);
  if (!trusted(pairs)) return null;
  // Stopped at a gap that is no filler: the repeat ends where that gap begins.
  const stop = wide && pairs.length < wide.length ? pairs[pairs.length - 1][1] + 1 : now.length;
  return lineUpEnd(text, was, now, pairs, true, stop);
}

/**
 * Where `text` goes on past a line-up (`pairs`) of the earlier text's tokens (`was`) with its own (`now`): after
 * the last token that lines up, and as many more as `was` has after the one it lines up with (they were revised),
 * none past a sentence end. The repeat spans no more tokens than `was` has after the word or so of its own before
 * it, plus, with `inserted`, the words of its own inside it, and runs no further than token `stop`. Null when the
 * line-up holds less than half of `was`, or starts later than a word or so in.
 */
function lineUpEnd(
  text: string,
  was: readonly Token[],
  now: readonly Token[],
  pairs: Pairs | null,
  inserted: boolean,
  stop = now.length,
): number | null {
  if (!pairs || pairs.length === 0 || pairs.length < was.length * MIN_MATCHED_SHARE) return null;
  const [firstWas, first] = pairs[0];
  if (sizeOf(now, 0, first) >= MIN_KEPT_WORDS) return null;
  const [lastWas, lastNow] = pairs[pairs.length - 1];
  const inside = inserted ? Math.max(0, lastNow - first - (lastWas - firstWas)) : 0;
  let next = Math.min(lastNow + 1 + (was.length - 1 - lastWas), first + was.length + inside, stop);
  // A sentence end after the last token that lines up ends the repeat: the words after it are the press's, not revised ones.
  for (let j = lastNow; j < next - 1; j++) {
    if (endsSentence(text, now, j)) {
      next = j + 1;
      break;
    }
  }
  return next < now.length ? now[next].start : text.length;
}

/** The token at `j` ends a sentence: its text up to the next token closes with one. */
function endsSentence(text: string, tokens: readonly Token[], j: number): boolean {
  return j >= 0 && j < tokens.length - 1 && SENTENCE_END.test(text.slice(tokens[j].start, tokens[j + 1].start));
}

/** Some token in `tokens[from..to)` ends a sentence. */
function sentenceEndIn(text: string, tokens: readonly Token[], from: number, to: number): boolean {
  for (let j = from; j < to; j++) if (endsSentence(text, tokens, j)) return true;
  return false;
}

/**
 * A line-up of `earlier` (`was`) in `text` (`now`) up to its first gap that is no filler: more than `MAX_INSERTED`
 * words of its own, or a sentence end that `earlier` has not there. What follows such a gap is new speech.
 */
function fillersOnly(earlier: string, was: readonly Token[], text: string, now: readonly Token[], pairs: Pairs): Pairs {
  let k = 1;
  for (; k < pairs.length; k++) {
    const [i0, j0] = pairs[k - 1];
    const [i1, j1] = pairs[k];
    if (j1 - j0 - (i1 - i0) > MAX_INSERTED) break;
    if (sentenceEndIn(text, now, j0, j1) && !sentenceEndIn(earlier, was, i0, i1)) break;
  }
  return pairs.slice(0, k);
}

/** What a final left standing of the shown text: the earlier stretches before it, what followed it, or both. */
type KeptPart = 'head' | 'tail' | 'both';

interface Closing {
  text: string;
  kept: KeptPart | null;
  /** The shown text kept after the final, '' for none. */
  tail: string;
}

/** The later stretches a final is not for, left open: their shown text, where each of them but the last ends in it, and where that text began in the shown text. */
interface LeftOpen {
  text: string;
  ends: number[];
  from: number;
}

/** The stretch of the shown text that offset `at` is in: how many earlier stretches end at or before it. */
function stretchAt(ends: readonly number[], at: number): number {
  let stretch = 0;
  while (stretch < ends.length && ends[stretch] <= at) stretch++;
  return stretch;
}

/**
 * Where the kept head ends in the shown text, 0 for none: the whole earlier stretches before the stretch the final
 * begins in (`late`: the line-up as late in the shown text as it goes), when they are worth keeping. Never part of a
 * stretch, and nothing when the final begins with words of its own, which may say those stretches again.
 */
function keptHeadEnd(shown: string, ends: readonly number[], shownTokens: readonly Token[], finalTokens: readonly Token[], late: Pairs): number {
  const [finalFirst, shownFirst] = late[0];
  if (sizeOf(finalTokens, 0, finalFirst) >= MIN_KEPT_WORDS) return 0;
  const stretch = stretchAt(ends, shownTokens[shownFirst].start);
  if (stretch === 0) return 0;
  const end = ends[stretch - 1];
  return sizeOf(tokensOf(shown.slice(0, end))) >= MIN_KEPT_WORDS ? end : 0;
}

/**
 * The shown text after the final's last word (`early`: the line-up as early in the shown text as it goes), when it is
 * worth keeping: from a sentence end at that word or the word after it, or all of it when it is long; nothing when the
 * final ends with words of its own, which may say it again.
 */
function keptTail(shown: string, shownTokens: readonly Token[], finalTokens: readonly Token[], early: Pairs): string {
  const [finalLast, shownLast] = early[early.length - 1];
  if (sizeOf(finalTokens, finalLast + 1) >= MIN_KEPT_WORDS) return '';
  const afterSentence = endsSentence(shown, shownTokens, shownLast) ? shownLast + 1
    : endsSentence(shown, shownTokens, shownLast + 1) ? shownLast + 2
      : -1;
  const from = afterSentence >= 0 && sizeOf(shownTokens, afterSentence) >= MIN_KEPT_WORDS ? afterSentence
    : sizeOf(shownTokens, shownLast + 1) >= LONG_TAIL_WORDS ? shownLast + 1
      : -1;
  return from < 0 ? '' : shown.slice(shownTokens[from].start).trim();
}

/**
 * The text a segment closes with when its final comes, and the stretches it leaves open (`ends`: where each earlier
 * stretch ends in `shown`). A final is for the stretches up to the one its last matched word is in, the line-up as
 * early in the shown text as it goes, so a later stretch saying its last word again is not its. But when its words
 * fit wholly in later stretches (the line-up as late as it goes, trusted, begins after that stretch), it is for those,
 * up to that line-up's last match: a short final whose words an earlier stretch says too is the last stretch's. The
 * later stretches are not its, and are left open when they hold a word. A final that ends with words of its own after
 * that match is for every stretch, as those words may say the later ones again. With no early line-up to trust,
 * nothing is left open.
 */
function closingText(shown: string, ends: readonly number[], final: string): Closing & { open: LeftOpen | null } {
  let stretch = ends.length;
  if (ends.length > 0) {
    const shownTokens = tokensOf(shown);
    const finalTokens = tokensOf(final);
    const early = alignEarly(finalTokens, shownTokens);
    if (trusted(early)) {
      const late = alignLate(finalTokens, shownTokens);
      const stretchOf = (pair: [number, number]) => stretchAt(ends, shownTokens[pair[1]].start);
      const earlyStretch = stretchOf(early[early.length - 1]);
      const lineUp = trusted(late) && stretchOf(late[0]) > earlyStretch ? late : early;
      const [finalLast, shownLast] = lineUp[lineUp.length - 1];
      if (sizeOf(finalTokens, finalLast + 1) < MIN_KEPT_WORDS) stretch = stretchAt(ends, shownTokens[shownLast].start);
    }
  }
  const rest = stretch < ends.length ? shown.slice(ends[stretch]) : '';
  const open = rest.trim();
  if (tokensOf(open).length === 0) return { ...reconciled(shown, ends, final), open: null };
  const from = ends[stretch] + rest.length - rest.trimStart().length;
  return {
    ...reconciled(shown.slice(0, ends[stretch]), ends.slice(0, stretch), final),
    open: { text: open, ends: ends.slice(stretch + 1).map((end) => end - from), from },
  };
}

/**
 * The text a segment closes with when its final comes, against the stretches the final is for (`ends`: where each
 * earlier one ends in `shown`). A final covering the whole shown text replaces it, being the better text; one covering
 * only its end keeps the whole earlier stretches (their final went missing); one covering only its start keeps what
 * follows (a model that finalises only a stretch's first sentence). With a head kept, what follows the final is
 * looked for only after it: the final's words found in the head as well are the head's own. A weak line-up keeps
 * nothing.
 */
function reconciled(shown: string, ends: readonly number[], final: string): Closing {
  const shownTokens = tokensOf(shown);
  const finalTokens = tokensOf(final);
  const late = alignLate(finalTokens, shownTokens);
  const headEnd = trusted(late) ? keptHeadEnd(shown, ends, shownTokens, finalTokens, late) : 0;
  const head = shown.slice(0, headEnd).trim();
  const afterHead = headEnd > 0 ? shownTokens.findIndex((token) => token.start >= headEnd) : 0;
  const early = afterHead < 0 ? null : alignEarlyFrom(finalTokens, shownTokens, afterHead);
  const tail = trusted(early) ? keptTail(shown, shownTokens, finalTokens, early) : '';
  // Both read off line-ups that disagree (the final's words found twice, far apart): neither is kept.
  if (head && tail && late && early && late[0][1] > early[early.length - 1][1]) return { text: final, kept: null, tail: '' };
  const kept: KeptPart | null = head && tail ? 'both' : head ? 'head' : tail ? 'tail' : null;
  return { text: joinText(joinText(head, final), tail), kept, tail };
}

type Sink = Pick<AdapterEvents, 'segmentOpened' | 'segmentText' | 'segmentClosed'>;

/** What the segments say for the Logs, never per interim: a stall closing a segment, a late final dropped or cut, a final that left shown text standing. */
export type SegmentReport = (
  type: 'segment.stalled' | 'segment.late_final' | 'segment.final_partial' | 'segment.cancelled_final',
  payload: Record<string, unknown>,
) => void;

export class TranscriptSegments {
  private readonly sink: Sink;
  private readonly refs: RefCounter;
  private readonly clock: Clock;
  private readonly detected: boolean;
  private readonly report: SegmentReport;

  private ref: number | null = null;
  /** Where each stretch of speech before the last ends in the shown text; the last stretch's interims follow the last of them. */
  private ends: number[] = [];
  private shown = '';
  private sent = '';
  private boundary = false;
  /** The server said speech ended and has not said it began again: an interim now revises what was said, and the stall counts from it. */
  private speechEnded = false;
  /** Text a closed segment showed that its final never covered (a stall's, or kept past a partial final): a later final repeating it is that segment's. */
  private stalled = '';
  /**
   * A press was taken back: what comes until its final or the next speech is that press's, however late. Only the next
   * press bounds it: `FINAL_STALL_MS` after that press began with neither come, its START never came.
   */
  private dropping = false;
  /**
   * The last press begun (manual turns) has not had its ACTIVITY_START from the server yet. Presses come one at a time
   * and the server says a START about 40 ms after the press, so one still owed at the next press never came.
   */
  private startOwed = false;
  /** Where the words of the press whose START came last begin in the shown text: 0 when the open segment holds only its words, or none is open. */
  private pressFrom = 0;
  /** That START came and none of its interims yet: where the first one lands is where its words begin. */
  private pressPending = false;
  /**
   * The earlier press's text that the last stretch's interims say again before that press's words, when they took
   * the earlier stretches' place: in each of them, its words begin after its repeat.
   */
  private pressRepeat = '';
  private stopped = false;
  /** A final is closing a segment and leaving its later stretches open: they are the open segment already. */
  private handingOn = false;
  private cancelStall: (() => void) | null = null;
  private cancelDropping: (() => void) | null = null;
  /** Set while a press taken back before its START waits for it: that START begins the press's dropping. */
  private cancelDropAtStart: (() => void) | null = null;

  constructor(o: { sink: Sink; refs: RefCounter; clock: Clock; detected: boolean; report?: SegmentReport }) {
    this.sink = o.sink;
    this.refs = o.refs;
    this.clock = o.clock;
    this.detected = o.detected;
    this.report = o.report ?? (() => {});
  }

  /** A segment is open, or a final is closing one and leaving its later stretches open as the next. */
  get open(): boolean {
    return this.ref !== null || this.handingOn;
  }

  interim(text: string): void {
    const t = text.trim();
    if (this.stopped || this.dropping || !t) return;
    // During speech its final is not due yet; after it, the stall waits for the final from this interim on.
    if (this.speechEnded) this.armStall();
    else this.clearStall();
    if (this.boundary) {
      this.boundary = false;
      if (this.shown.length > this.committedLength()) this.ends.push(this.shown.length);
    }
    const { shown, pressFrom } = this.withInterim(t);
    this.shown = shown;
    this.pressFrom = pressFrom;
    this.pressPending = false;
    this.ensureOpen();
    if (shown !== this.sent) {
      this.sent = shown;
      this.sink.segmentText({ ref: this.ref!, text: shown });
    }
  }

  final(text: string, languageCode?: string): void {
    if (this.stopped) return;
    const stalled = this.stalled;
    this.stalled = '';
    let t = text.trim();
    if (stalled && !this.dropping) {
      const at = repeatEnd(stalled, t);
      if (at !== null) {
        t = t.slice(at).trim();
        this.report('segment.late_final', { action: t ? 'cut' : 'dropped' });
        // A late final for a stretch already closed: nothing of it is left, so the open segment (another stretch) stays as it is.
        if (!t) return;
      }
    }
    if (this.dropping) {
      // The taken-back press's final: dropped, and its dropping is over. A segment still open is an earlier press's, left as it is.
      this.report('segment.cancelled_final', {});
      this.endDropping();
      if (this.ref === null) {
        this.clearStall();
        this.resetText();
      }
      return;
    }
    if (!t) {
      this.clearStall();
      if (this.ref !== null) this.emitTakeBack();
      this.resetText();
      return;
    }
    this.ensureOpen();
    const ref = this.ref!;
    const closing = closingText(this.shown, this.ends, t);
    // The stretches left open keep the stall timer: when their speech has ended, it closes them if no final comes.
    if (closing.open === null) {
      this.clearStall();
      if (closing.kept) this.report('segment.final_partial', { ref, kept: closing.kept });
    }
    const language = this.detected ? appLanguageOf(languageCode) : null;
    this.sink.segmentText({ ref, text: closing.text, ...(language ? { language } : {}) });
    this.stalled = closing.tail;
    if (closing.open === null) {
      this.closeSegment();
      return;
    }
    const open = this.closeLeavingOpen(closing.open);
    if (open !== null) this.report('segment.final_partial', { ref, kept: closing.kept, open });
  }

  /**
   * The server heard speech begin: under manual turns, the last press's START. A taken-back press's own START begins
   * its dropping, the speech before it left as it is. Any other ends a take-back's dropping: the server says it in
   * order with its transcriptions, so a cancelled press's late interims and final come before it. What follows it is
   * that press's words.
   */
  activityStarted(): void {
    if (this.stopped) return;
    this.speechEnded = false;
    this.startOwed = false;
    if (this.cancelDropAtStart !== null) {
      this.endDropAtStart();
      this.startDropping();
      return;
    }
    this.clearStall();
    this.endDropping();
    this.pressFrom = this.ref === null ? 0 : this.shown.length;
    this.pressPending = true;
    this.pressRepeat = '';
  }

  activityEnded(): void {
    if (this.stopped) return;
    this.boundary = true;
    this.speechEnded = true;
    this.armStall();
  }

  /**
   * A press began (manual turns): the server's ACTIVITY_START for it is owed, and one owed for an earlier press never
   * came. A taken-back press's dropping ends at that START, or `FINAL_STALL_MS` on when it does not come.
   */
  pressBegan(): void {
    if (this.stopped) return;
    this.endDropAtStart();
    this.startOwed = true;
    if (this.dropping && this.cancelDropping === null) {
      this.cancelDropping = this.clock.setTimeout(() => {
        this.cancelDropping = null;
        this.dropping = false;
      }, FINAL_STALL_MS);
    }
  }

  /**
   * The last press begun was cancelled: its own words, those after the server's ACTIVITY_START for it, are taken
   * back, and what follows is dropped until its final or the next speech, however late (`dropping`).
   * Before that START nothing shown is its: what is shown stays, and the dropping begins at the START (given up
   * `FINAL_STALL_MS` after the cancel, or at the next press, when it does not come). After it, a segment holding only
   * its words is taken back whole. One holding earlier text before them closes with that text as it stands, as its
   * stall would: the server says a press's final just before its end, so an earlier press's final missing at this
   * press's START will not come.
   */
  takeBack(): void {
    if (this.stopped) return;
    if (this.startOwed) {
      this.endDropAtStart();
      this.cancelDropAtStart = this.clock.setTimeout(() => {
        this.cancelDropAtStart = null;
      }, FINAL_STALL_MS);
      return;
    }
    if (this.ref !== null && this.pressFrom > 0) {
      this.closeEarlierText();
    } else {
      this.clearStall();
      if (this.ref !== null) this.emitTakeBack();
      this.resetText();
    }
    this.startDropping();
  }

  abandon(): void {
    if (this.stopped) return;
    this.clearStall();
    if (this.ref !== null) this.closeSegment();
    this.resetText();
    this.endDropping();
    this.endDropAtStart();
  }

  stop(): void {
    this.stopped = true;
    this.clearStall();
    this.endDropping();
    this.endDropAtStart();
  }

  /** How much of the shown text the earlier stretches hold. */
  private committedLength(): number {
    return this.ends.length > 0 ? this.ends[this.ends.length - 1] : 0;
  }

  /**
   * The shown text with the last stretch's interim `t`: after the earlier stretches, less the word or so it repeats of
   * them. An interim that says the earlier stretches again from one of their starts (its interims did not restart)
   * takes their place from there, and they are one stretch with it. Also where the last press's words begin in it: a
   * press's first interim begins them where it lands; one saying the text before them again keeps that text the
   * earlier press's, so they begin after its repeat (`afterRepeat`; where it lands when it does not say that text
   * again), in that interim and in the stretch's later ones.
   */
  private withInterim(t: string): { shown: string; pressFrom: number } {
    const committed = this.shown.slice(0, this.committedLength());
    for (let k = 0; k < this.ends.length; k++) {
      const from = k === 0 ? 0 : this.ends[k - 1];
      const earlier = committed.slice(from).trim();
      if (sizeOf(tokensOf(earlier)) >= MIN_KEPT_WORDS && repeatEnd(earlier, t) !== null) {
        this.ends = this.ends.slice(0, k);
        const shown = joinText(committed.slice(0, from), t);
        if (this.pressFrom <= from) return { shown, pressFrom: this.pressPending ? from : this.pressFrom };
        const before = committed.slice(from, this.pressFrom).trim();
        const end = before ? afterRepeat(before, t) : null;
        this.pressRepeat = end === null ? '' : before;
        return { shown, pressFrom: end === null ? from : shown.length - t.length + end };
      }
    }
    const rest = dropOverlap(committed, t);
    const shown = joinText(committed, rest);
    if (this.pressPending) return { shown, pressFrom: committed.length };
    // Its words begin inside the last stretch, after the repeat of the earlier press's text that each interim says again.
    if (this.pressFrom > committed.length && this.pressRepeat) {
      const end = afterRepeat(this.pressRepeat, rest);
      if (end !== null) return { shown, pressFrom: shown.length - rest.length + end };
      // It no longer says the earlier press's text: what it shows is all the last press's.
      this.pressRepeat = '';
    }
    return { shown, pressFrom: Math.min(this.pressFrom, committed.length) };
  }

  private ensureOpen(): void {
    if (this.ref !== null) return;
    this.ref = this.refs.next++;
    this.sink.segmentOpened({ ref: this.ref, side: 'source' });
  }

  /**
   * Closes the open segment and opens the next with the stretches its final left open: their text and ends, and
   * whether their speech has ended. Through the close, `open` stays true, so it is no gap between segments. Returns
   * the new segment's ref; null when the close stopped these segments, which then say nothing more.
   */
  private closeLeavingOpen(open: LeftOpen): number | null {
    const boundary = this.boundary;
    const pressFrom = this.pressFrom;
    const pressRepeat = this.pressRepeat;
    this.handingOn = true;
    try {
      this.closeSegment();
    } finally {
      this.handingOn = false;
    }
    if (this.stopped) return null;
    this.ensureOpen();
    this.shown = open.text;
    this.sent = open.text;
    this.ends = open.ends;
    this.boundary = boundary;
    this.pressFrom = Math.max(0, pressFrom - open.from);
    this.pressRepeat = pressRepeat;
    this.sink.segmentText({ ref: this.ref!, text: open.text });
    return this.ref!;
  }

  /**
   * A press taken back after its START whose words follow earlier text in the open segment: its words go (`pressFrom`
   * on), and the earlier text closes as it was, its final not come.
   */
  private closeEarlierText(): void {
    if (this.pressFrom < this.shown.length) {
      this.shown = this.shown.slice(0, this.pressFrom).trimEnd();
      if (this.shown !== this.sent) {
        this.sent = this.shown;
        this.sink.segmentText({ ref: this.ref!, text: this.shown });
      }
    }
    this.closeStalled();
  }

  /** Closes the open segment as it stands, its final not come: a later final repeating it is that segment's. */
  private closeStalled(): void {
    this.clearStall();
    this.report('segment.stalled', { ref: this.ref });
    this.stalled = this.shown;
    this.closeSegment();
  }

  private emitTakeBack(): void {
    this.sink.segmentText({ ref: this.ref!, text: '', heard: { pieces: [], stableLen: 0 } });
    this.closeSegment();
  }

  private closeSegment(): void {
    const ref = this.ref!;
    this.ref = null;
    this.resetText();
    this.sink.segmentClosed({ ref });
  }

  private resetText(): void {
    this.ends = [];
    this.shown = '';
    this.sent = '';
    this.boundary = false;
    this.pressFrom = 0;
    this.pressRepeat = '';
  }

  /** The stall, counted from now: `FINAL_STALL_MS` on, a segment still open closes as it stands. */
  private armStall(): void {
    this.clearStall();
    this.cancelStall = this.clock.setTimeout(() => {
      this.cancelStall = null;
      if (this.ref !== null) this.closeStalled();
    }, FINAL_STALL_MS);
  }

  private clearStall(): void {
    this.cancelStall?.();
    this.cancelStall = null;
  }

  /** What comes from now is a taken-back press's: dropped until its final or the next speech (`dropping`). */
  private startDropping(): void {
    this.endDropping();
    // A take-back whose close retired these segments' connection: nothing more comes to drop.
    if (this.stopped) return;
    this.dropping = true;
  }

  private endDropping(): void {
    this.dropping = false;
    this.cancelDropping?.();
    this.cancelDropping = null;
  }

  /** A taken-back press's START no longer begins a dropping. */
  private endDropAtStart(): void {
    this.cancelDropAtStart?.();
    this.cancelDropAtStart = null;
  }
}
