/**
 * The commit rule for live text from re-run hypotheses. One instance per segment, fed each re-run's hypothesis in
 * order: text the last `agree` runs agree on (less a held-back tail) settles, and settled text never changes.
 * Pure: no I/O, no clock; `at` is audio seconds from the segment's first sample.
 */

export interface Token {
  /** NFKC + lower-cased token text, for comparing hypotheses. */
  norm: string;
  /** `[start, end)` indexes the original text. */
  start: number;
  end: number;
  /** CJK or a script written without spaces: one character (with its marks) per token, and two held back, not one. */
  cjk: boolean;
}

export interface CommitOptions {
  /** Consecutive runs that must agree on a token before it settles. */
  agree: number;
  /** How many of the settled tokens' tail are used to find where the settled text ends in a new hypothesis. */
  anchor: number;
  /** Audio seconds of unchanged tokens after which the hold-back is lifted. */
  settleSec: number;
}

export const COMMIT_DEFAULTS: CommitOptions = { agree: 3, anchor: 6, settleSec: 0.6 };

const CJK = /\p{scx=Han}|\p{scx=Hira}|\p{scx=Kana}|\p{scx=Hang}/u;
/** Scripts written without spaces between words: Thai, Lao, Khmer, Burmese. */
const SPACELESS = /\p{scx=Thai}|\p{scx=Lao}|\p{scx=Khmr}|\p{scx=Mymr}/u;
/** What stays with the character before it: combining marks, and Thai and Lao sara am (a vowel sign Unicode files as a letter). */
const MARK = /[\p{M}ำຳ]/u;
const WORD = /[\p{L}\p{N}\p{M}'’]/u;
const norm = (s: string): string => s.normalize('NFKC').toLowerCase();
const DIGIT = /\p{Nd}/u;
/** Marks that end a sentence (Latin, CJK, Devanagari, Arabic, Urdu, Armenian, Ethiopic, Greek question mark U+037E, Burmese, Khmer); settle leaves one that ends the hypothesis, to settle with the next word or the final. */
const SENTENCE_MARK = /[.!?。！？．｡…‽।॥؟۔։።\u037E။។]/u;

/**
 * Characters of CJK or a script written without spaces one token each (in the latter with the marks that follow
 * them, so a vowel sign or tone mark is never split from its character), other scripts' runs of letters/digits/marks
 * one token each; the rest separates.
 * CJK punctuation (。、「」・) has Han or Kana in its script extensions, so it is a token too.
 */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  let wordStart = -1;
  /** End of the last token of a script written without spaces, which a mark right there joins. */
  let spacelessEnd = -1;
  const closeWord = (end: number) => {
    if (wordStart >= 0) out.push({ norm: norm(text.slice(wordStart, end)), start: wordStart, end, cjk: false });
    wordStart = -1;
  };
  let i = 0;
  for (const ch of text) {
    const next = i + ch.length;
    const form = ch.normalize('NFKC');
    if (CJK.test(form)) {
      closeWord(i);
      out.push({ norm: norm(ch), start: i, end: next, cjk: true });
    } else if (spacelessEnd === i && MARK.test(ch)) {
      const t = out[out.length - 1];
      t.end = spacelessEnd = next;
      t.norm = norm(text.slice(t.start, next));
    } else if (SPACELESS.test(form)) {
      closeWord(i);
      out.push({ norm: norm(ch), start: i, end: next, cjk: true });
      spacelessEnd = next;
    } else if (WORD.test(form)) {
      if (wordStart < 0) wordStart = i;
    } else {
      closeWord(i);
    }
    i = next;
  }
  closeWord(text.length);
  return out;
}

/**
 * Where the tail of `settled` (its last `m` tokens) ends in `hyp`: semi-global edit distance with a free start,
 * accepted at most ⌊n/3⌋ edits. Ties go to an end on the tail's last token, then (for a match with edits, a tail
 * ending in a word without digits) to an end right after a token with digits that is not in the tail, so a number
 * the re-run now writes as digits ends where the settled words did (`twenty five` → `25`, not `25 apples`), then to
 * the end nearest where `settled` would end if `hyp` just grew.
 * With `whole`, where all of `settled` ends in `hyp`, from `hyp`'s start, at any cost.
 * Returns the index in `hyp` just after the match, -1 for none, 0 when `settled` is empty.
 */
export function anchorEnd(settled: readonly string[], hyp: readonly string[], m = 6, whole = false): number {
  if (!settled.length) return 0;
  const tail = whole ? settled : settled.slice(-Math.min(m, settled.length));
  const n = tail.length;
  // row 0: a free start, or with `whole` the start of `hyp`
  let prev = whole ? Int32Array.from({ length: hyp.length + 1 }, (_, j) => j) : new Int32Array(hyp.length + 1);
  for (let i = 1; i <= n; i++) {
    const cur = new Int32Array(hyp.length + 1);
    cur[0] = i;
    for (let j = 1; j <= hyp.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (tail[i - 1] === hyp[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  // Ties: an end on the tail's last token itself (a word inserted before it is not it); then, when the match has
  // edits and the tail's last token has no digit, an end right after a token with digits that the tail does not have
  // (a number the re-run now writes as digits ends where the settled words ended, and the word after it is new; a
  // settled unit after the number that the re-run changed stays, with the new one after it: `thirty dollars` +
  // `30 euros`; digits the tail has are settled text, not such a number: `3 cats` + `3 cat`); then the end nearest
  // where `settled` would end if `hyp` just grew, also among several such digit ends.
  const wordEnd = !DIGIT.test(tail[n - 1]);
  const inTail = new Set(tail);
  let best = Infinity;
  let bj = 0;
  let bOn = false;
  let bDigit = false;
  for (let j = 0; j <= hyp.length; j++) {
    const on = j > 0 && hyp[j - 1] === tail[n - 1];
    const digit = wordEnd && prev[j] > 0 && j > 0 && DIGIT.test(hyp[j - 1]) && !inTail.has(hyp[j - 1]);
    const nearer = Math.abs(j - settled.length) < Math.abs(bj - settled.length);
    if (prev[j] < best || (prev[j] === best && (on !== bOn ? on : digit !== bDigit ? digit : nearer))) {
      best = prev[j];
      bj = j;
      bOn = on;
      bDigit = digit;
    }
  }
  return whole || best <= Math.floor(n / 3) ? bj : -1;
}

const WORD_VALUE = new Map<string, number>([
  ...['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
    'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'].map((w, i): [string, number] => [w, i]),
  ...['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'].map((w, i): [string, number] => [w, 20 + 10 * i]),
  ...[...'〇一二三四五六七八九'].map((c, i): [string, number] => [c, i]), ['零', 0], ['两', 2],
]);
/** Words that multiply what stands before them, and the ones among them that close a group (`two thousand`, 二万). */
const WORD_TIMES = new Map<string, number>([
  ['hundred', 100], ['thousand', 1e3], ['million', 1e6], ['十', 10], ['百', 100], ['千', 1e3], ['万', 1e4], ['億', 1e8], ['亿', 1e8],
]);
const GROUPS = new Set(['thousand', 'million', '万', '億', '亿']);
const isNumberWord = (w: string): boolean => WORD_VALUE.has(w) || WORD_TIMES.has(w) || w === 'and';

/** The number that English or Chinese/Japanese number words count to; null when they are not one number. */
function numberOf(words: readonly string[]): number | null {
  if (!words.length || words[0] === 'and' || words[words.length - 1] === 'and') return null;
  let total = 0;
  let group = 0;
  let unit: number | null = null;
  for (const w of words) {
    const times = WORD_TIMES.get(w);
    const value = WORD_VALUE.get(w);
    if (times !== undefined) {
      if (GROUPS.has(w)) {
        total += (group + (unit ?? 0) || 1) * times;
        group = 0;
      } else {
        group += (unit ?? 1) * times;
      }
      unit = null;
    } else if (value !== undefined) {
      if (unit === null || (unit === 0 && CJK.test(w))) unit = value;                      // also 一百零五
      else if (unit >= 20 && unit % 10 === 0 && value > 0 && value < 10) unit += value;   // twenty five
      else return null;                                                                    // two numbers
    } else if (w !== 'and') {
      return null;
    }
  }
  return total + group + (unit ?? 0);
}

/** Whether number words can be written as the digits `digits`: counted, digit by digit (`one two three`, 二〇二五), or as a year (`nineteen ninety`). */
function saysDigits(words: readonly string[], digits: string): boolean {
  if (numberOf(words) === Number(digits)) return true;
  const values = words.map((w) => WORD_VALUE.get(w));
  if (words.length > 1 && values.every((v) => v !== undefined && v < 10)) return values.join('') === digits;
  if (!/^[1-9][0-9][1-9][0-9]$/.test(digits)) return false;
  return words.some((_, i) => i > 0 && numberOf(words.slice(0, i)) === Number(digits.slice(0, 2)) && numberOf(words.slice(i)) === Number(digits.slice(2)));
}

const POINT = new Set(['point', '点', '點']);
/** The number a text ends in, with its thousands marks and decimal part. */
const LAST_NUMBER = /(?<![0-9.,])([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?[^\p{L}\p{N}]*$/u;

/** Whether number words say the digits after a point: one by one, every zero too, or counted (`point twenty five`). */
function saysFraction(words: readonly string[], digits: string): boolean {
  const values = words.map((w) => WORD_VALUE.get(w));
  if (values.every((v) => v !== undefined && v < 10)) return values.join('') === digits;
  return !digits.startsWith('0') && numberOf(words) === Number(digits);
}

/** Whether number words can be written as `whole`, or as `whole.fraction` (`twenty five point five`, `point five` for 0.5). */
function saysNumber(words: readonly string[], whole: string, fraction: string | undefined): boolean {
  if (fraction === undefined) return saysDigits(words, whole);
  const p = words.findIndex((w) => POINT.has(w));
  return p >= 0 && (p === 0 ? Number(whole) === 0 : saysDigits(words.slice(0, p), whole)) && saysFraction(words.slice(p + 1), fraction);
}

/**
 * How many of `words` are heard once `hypothesis` has reached `upTo` of them: when it ends in digits that stand for
 * number words going on past `upTo` (`twenty five` heard as `25`), all of that number.
 */
function pastNumber(words: readonly string[], upTo: number, hypothesis: string): number {
  const text = hypothesis.normalize('NFKC');
  const [, whole, fraction] = LAST_NUMBER.exec(text) ?? /(?<![\p{L}\p{N}])([0-9]+)[^\p{L}\p{N}]*$/u.exec(text) ?? [];
  if (whole === undefined) return upTo;
  const inNumber = (w: string): boolean => isNumberWord(w) || (fraction !== undefined && POINT.has(w));
  for (let k = Math.max(1, upTo); k <= words.length && inNumber(words[k - 1]); k++) {
    for (let s = k - 1; s >= 0 && inNumber(words[s]); s--) if (saysNumber(words.slice(s, k), whole.replace(/,/g, ''), fraction)) return k;
  }
  return upTo;
}

/** A re-run's hypothesis and `at`, the end of the audio window it was run on. */
interface Hyp { text: string; toks: Token[]; at: number }

const norms = (toks: readonly Token[]): string[] => toks.map((t) => t.norm);
const ALNUM = /^[\p{L}\p{N}]$/u;
const LETTER = /[\p{L}\p{N}]/u;
/** A letter or digit of a script written with spaces between words (not CJK, not Thai etc.). */
const isNonCjkAlnum = (ch: string | undefined): boolean => {
  if (!ch || !ALNUM.test(ch)) return false;
  const form = ch.normalize('NFKC');
  return !CJK.test(form) && !SPACELESS.test(form);
};

/**
 * At the start of a text cut right after a word: the marks that belong to that word (also `“` closing a German quote,
 * and French marks after a space), and a dash standing between the two.
 */
const MARKS_BEFORE = /^(?:(?![¿¡#@&§])[\p{Pe}\p{Pf}\p{Po}]|[“‘](?=\s|$)|\s+(?:[!?;:]|»(?=\s|$)))*\s*(?:\p{Pd}+\s+)?/u;
/** The marks right after a word that stay with it, French ones after a space too: not a quote or bracket that opens what follows. */
const MARKS_AFTER = /^(?:(?![\p{Ps}\p{Pi}¿¡])[^\p{L}\p{N}\p{M}\s'’]|[“‘](?=\s|$)|\s+(?:[!?;:]|»(?=\s|$)))*/u;

/** A mark that belongs to the words after it, though it can be a token of its own (「). */
const OPENS = /^[\p{Ps}\p{Pi}¿¡]/u;

export class Commit {
  private readonly opts: CommitOptions;
  private settledText = '';
  private settledNorms: string[] = [];
  private hyps: Hyp[] = [];
  private prevNorms: string[] | null = null;
  private sameSince = 0;
  /** Text taken after the last settled token (a trailing mark at a pause); later text must not repeat it. */
  private takenTail = '';
  private settledAtSec = 0;
  /** Words at the start of its audio that another segment's text already has (see {@link seed}). */
  private seedNorms: readonly string[] = [];

  constructor(opts: Partial<CommitOptions> = {}) {
    this.opts = { ...COMMIT_DEFAULTS, ...opts };
  }

  get settled(): string {
    return this.settledText;
  }

  /**
   * Audio seconds the settled text was heard in: at the last settle, the window end of the oldest of the agreeing
   * runs (every one of them has the settled text). 0 while nothing is settled.
   */
  get settledAt(): number {
    return this.settledAtSec;
  }

  /**
   * This segment was cut from another whose text keeps `norms`, words heard at the start of this one's audio: they
   * count as settled here but are never part of its text. Before the first push.
   */
  seed(norms: readonly string[]): void {
    if (!norms.length) return;
    this.settledNorms = [...norms];
    this.seedNorms = [...norms];
  }

  /** It was seeded and nothing of its own has settled: its audio so far may not reach past the seed. */
  get seedOnly(): boolean {
    return this.seedNorms.length > 0 && !this.settledText;
  }

  /** The start of a seeded segment's text, without the mark that ended the words before it. */
  private lead(text: string): string {
    return this.seedOnly ? text.replace(MARKS_BEFORE, '') : text;
  }

  /**
   * Where the settled text ends in `toks`. With no acceptable anchor for its tail (the model rewrote it, e.g.
   * 千九百七十六 → 1976, in a number of tokens that differs), where all of it ends when matched from the start.
   */
  private restStart(toks: readonly Token[]): number {
    const a = anchorEnd(this.settledNorms, norms(toks), this.opts.anchor);
    return a >= 0 ? a : anchorEnd(this.settledNorms, norms(toks), this.opts.anchor, true);
  }

  /** `text` after the last settled token, without the mark `settledText` already carries. */
  private afterSettled(text: string): string {
    if (!this.takenTail) return text;
    if (text.startsWith(this.takenTail)) return text.slice(this.takenTail.length);
    return text.replace(/^[^\p{L}\p{N}\p{M}\s'’]+/u, '');
  }

  push(hypothesis: string, at: number): { settled: string; tentative: string } {
    const toks = tokenize(hypothesis);
    const n = norms(toks);
    if (this.prevNorms === null || n.length !== this.prevNorms.length || n.some((x, i) => x !== this.prevNorms![i])) {
      this.sameSince = at;
    }
    this.prevNorms = n;
    this.hyps.push({ text: hypothesis, toks, at });
    if (this.hyps.length > this.opts.agree) this.hyps.shift();

    const newest = this.hyps[this.hyps.length - 1];
    const r0 = this.restStart(newest.toks);
    const rest = newest.toks.slice(r0);
    if (this.hyps.length < this.opts.agree) return this.view(newest, r0);

    const rests = this.hyps.map((h) => norms(h.toks.slice(this.restStart(h.toks))));
    let c = rests[0].length;
    for (const x of rests.slice(1)) {
      let k = 0;
      while (k < c && k < x.length && x[k] === rests[0][k]) k++;
      c = k;
    }
    const still = at - this.sameSince >= this.opts.settleSec;
    const hold = still || !rest.length ? 0 : rest[rest.length - 1].cjk ? 2 : 1;
    c = Math.min(c, rest.length - hold);
    while (c > 0 && !LETTER.test(rest[c - 1].norm)) c--; // a mark token (CJK 。、) settles with the token after it
    if (c > 0) {
      const trail = still && c === rest.length ? newest.text.slice(rest[c - 1].end) : '';
      const lift = trail !== '' && !SENTENCE_MARK.test(trail); // a pause is not yet a sentence end
      const to = lift ? newest.text.length : rest[c - 1].end;
      const head = r0 > 0 ? this.lead(this.afterSettled(newest.text.slice(newest.toks[r0 - 1].end, rest[0].end))) : newest.text.slice(0, rest[0].end);
      this.settledText += head + newest.text.slice(rest[0].end, to);
      this.takenTail = lift ? trail : '';
      this.settledNorms.push(...norms(rest.slice(0, c)));
      this.settledAtSec = this.hyps[0].at;
      return { settled: this.settledText, tentative: newest.text.slice(to) };
    }
    return this.view(newest, r0);
  }

  private view(newest: Hyp, r0: number): { settled: string; tentative: string } {
    const tail = this.settledNorms.length && r0 > 0 ? this.lead(this.afterSettled(newest.text.slice(newest.toks[r0 - 1].end))) : newest.text;
    return { settled: this.settledText, tentative: tail };
  }

  /** The final's text with the settled prefix kept exactly as it was shown. */
  final(hypothesis: string): string {
    if (!this.settledNorms.length) return hypothesis;
    const toks = tokenize(hypothesis);
    const r = this.restStart(toks);
    const rest = r > 0 ? this.lead(this.afterSettled(hypothesis.slice(toks[r - 1].end))) : '';
    const glue = isNonCjkAlnum([...this.settledText].pop()) && isNonCjkAlnum([...rest][0]) ? ' ' : '';
    return this.settledText + glue + rest;
  }

  /**
   * The final's text when the segment was cut short after more had settled: `hypothesis` is of the audio before the cut,
   * and the settled words it does not reach were heard after it, so they are left out (the next segment hears them).
   * But the first `keep` characters stay whatever it says: whole sentences already sent to be translated. `carried` are
   * the kept words heard after the cut, for the next segment's {@link seed}: this one's own seed too, as far as the
   * hypothesis does not reach it. `moved` counts the words left out.
   */
  finalBefore(hypothesis: string, keep: number): { text: string; carried: string[]; moved: number } {
    const toks = tokenize(this.settledText);
    const heard = norms(tokenize(hypothesis));
    const seed = this.seedNorms;
    const all = [...seed, ...norms(toks)];
    let upTo = heard.length ? anchorEnd(heard, all, this.opts.anchor, true) : 0;
    upTo = pastNumber(all, upTo, hypothesis);
    while (upTo > 0 && upTo < all.length && !LETTER.test(all[upTo]) && !OPENS.test(all[upTo])) upTo++;   // a mark is heard with the words before it
    const reached = Math.max(0, upTo - seed.length);
    if (upTo >= all.length) return { text: this.final(hypothesis), carried: [], moved: 0 };
    const kept = toks.filter((t) => t.start < keep).length;
    let n = Math.max(reached, kept);
    while (n > 0 && n < toks.length && !LETTER.test(toks[n].norm) && !OPENS.test(toks[n].norm)) n++;   // a mark stays with the words before it
    const end = n === 0 ? 0 : toks[n - 1].end;
    const marks = n === 0 ? '' : MARKS_AFTER.exec(this.settledText.slice(end))![0];
    const carried = [...seed.slice(upTo), ...norms(toks.slice(reached, Math.max(kept, reached)))];
    while (carried.length && !LETTER.test(carried[0])) carried.shift();   // an opening mark by itself is not a word to match
    return { text: this.settledText.slice(0, end) + marks, carried, moved: toks.length - n };
  }
}
