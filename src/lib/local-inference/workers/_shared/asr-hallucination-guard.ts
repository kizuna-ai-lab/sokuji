/**
 * Three-layer, language-agnostic ASR hallucination guard for the local WebGPU
 * speech recognizers (Qwen3-ASR, Whisper and Cohere Transcribe workers):
 *
 *   1. Audio-level energy floor (`computeAudioEnergy` / `isSilentAudio`):
 *      Silero VAD can occasionally trigger on ambient fan hum, mic clicks, or
 *      near-silent tails. Skipping segments below the silence floor before
 *      running the ASR encoder saves GPU cycles and prevents silence-induced
 *      hallucinations.
 *
 *   2. Runaway repetition collapser (`collapseAsrRepetition`):
 *      Autoregressive ASR decoders can fall into degenerate single-unit loops
 *      ("設定、設定、設定、設定…"), multi-word phrase loops ("check it out, check it out, …"),
 *      or monotonic counting loops ("6, 7, 8, 9, …, 69"). Collapsing the loop
 *      down to a single copy recovers legitimate speech spoken before the loop.
 *
 *   3. Non-speech / pure-filler filter (`isAsrHallucination`):
 *      Drops outputs consisting solely of non-speech stage tags (`[music]`,
 *      `(applause)`, `♪ ... ♪`), punctuation, whitespace, or a single letter
 *      repeated 4+ times (`あああああ`, `eeeee`), without any language-specific
 *      phrase blocklist that could drop real meeting or video speech.
 */

/** Hard RMS floor below which an audio segment is treated as silence (~ -50.5 dBFS). */
export const MIN_SPEECH_RMS = 0.003;
/** Hard peak floor below which an audio segment is treated as silence (~ -38.4 dBFS). */
export const MIN_SPEECH_PEAK = 0.012;

export interface AudioEnergy {
  rms: number;
  peak: number;
}

/** Computes RMS amplitude and peak absolute sample magnitude for a mono Float32 PCM buffer. */
export function computeAudioEnergy(audio: Float32Array): AudioEnergy {
  if (audio.length === 0) return { rms: 0, peak: 0 };
  let sumSq = 0;
  let peak = 0;
  for (let i = 0; i < audio.length; i++) {
    const v = audio[i];
    const abs = v < 0 ? -v : v;
    if (abs > peak) peak = abs;
    sumSq += v * v;
  }
  return { rms: Math.sqrt(sumSq / audio.length), peak };
}

/**
 * True when an audio segment is effectively silence / ambient hiss: both its
 * RMS and peak fall below quiet-speaker floors (preserving real quiet speakers
 * around -40 dBFS while blocking mic noise floor / muted-mic hum).
 */
export function isSilentAudio(energy: AudioEnergy): boolean {
  return energy.rms < MIN_SPEECH_RMS && energy.peak < MIN_SPEECH_PEAK;
}

/**
 * Recognized non-speech stage cues emitted by ASR models (`♪ ... ♪`, `[MUSIC]`,
 * `(applause)`, `[BLANK_AUDIO]`, `[音楽]`, `（笑）`, `【拍手】`, etc.). Arbitrary
 * parenthetical speech such as `(see section 2)` is intentionally preserved.
 */
const NON_SPEECH_CUE =
  '(?:blank[_\\s-]?audio|music|applause|laughter|laughing|chuckles?|sighs?|silence|inaudible|noise|coughs?|cheering|音楽|拍手|笑い?|無音|雑音)';
const NON_SPEECH_TAG_RE = new RegExp(
  `(?:♪[^♪]*♪|[\\[\\(（【]\\s*${NON_SPEECH_CUE}(?:\\s+${NON_SPEECH_CUE})*\\s*[\\]\\)）】])`,
  'giu',
);

/** Normalizes a clause by stripping non-speech tags and punctuation (Unicode NFC, lowercase). */
function normalizeClause(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(NON_SPEECH_TAG_RE, ' ')
    .toLowerCase()
    .replace(/['’]/g, '')
    // Keep Unicode letters, numbers, and spaces; replace punctuation/symbols with space.
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/** True when a normalized clause is empty or a single letter repeated 4+ times (e.g. "あああああ", "eeeee"). */
function isNonSpeechOrFiller(norm: string): boolean {
  if (!norm) return true;
  const compact = norm.replace(/\s+/g, '');
  return compact.length >= 4 && /^(\p{L})\1+$/u.test(compact);
}

/**
 * Matches a 1–12 char non-space unit repeated 4+ consecutive times (with optional comma/space delimiters).
 * Periods and ellipses are never a unit, so "Wait...." or "えっと……" keep their punctuation.
 */
const SINGLE_UNIT_REPEAT_LOOP = /([^\s、,，。！？!?.…]{1,12})(?:[\s、,，]*\1){3,}/gu;
const WORD_TOKEN_RE = /[^\s、,，。！？!?]+/gu;
const SOFT_SEP_RE = /^[\s、,，]*$/u;
const INT_TOKEN_RE = /^\d+$/;
const MAX_PHRASE_REPEAT_WORDS = 8;
const MIN_PHRASE_REPEATS = 4;
const MIN_COUNTING_RUN = 8;

interface WordSpan {
  raw: string;
  norm: string;
  start: number;
  end: number;
}

function scanWordSpans(text: string): WordSpan[] {
  const spans: WordSpan[] = [];
  WORD_TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = WORD_TOKEN_RE.exec(text)) !== null) {
    spans.push({
      raw: m[0],
      norm: m[0].normalize('NFC').toLowerCase(),
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return spans;
}

function isSoftRange(text: string, words: readonly WordSpan[], from: number, toExclusive: number): boolean {
  for (let k = from; k < toExclusive - 1; k++) {
    if (!SOFT_SEP_RE.test(text.slice(words[k].end, words[k + 1].start))) return false;
  }
  return true;
}

const SEPARATOR_CHAR_RE = /^[\s,，、]+$/u;
const BREAK_SEP_CHAR_RE = /[\s、]/u;

/**
 * Linear-time check verifying that `match` is 4+ copies of `unit` separated by
 * whitespace or `、` (not contiguous digits like `10000` or comma-grouped
 * thousands like `1,000,000`). Only applies to 1–2 digit units so 3-digit
 * space-grouped thousands (`1 000 000 000 000`) are never collapsed.
 */
function isSpacedDigitLoop(match: string, unit: string): boolean {
  if (unit.length > 2) return false;
  if (!match.startsWith(unit) || !match.endsWith(unit)) return false;
  let pos = unit.length;
  let copies = 1;
  while (pos < match.length) {
    let sepEnd = pos;
    while (sepEnd < match.length && SEPARATOR_CHAR_RE.test(match[sepEnd])) sepEnd++;
    const sep = match.slice(pos, sepEnd);
    if (!sep || !BREAK_SEP_CHAR_RE.test(sep)) return false;
    if (!match.startsWith(unit, sepEnd)) return false;
    pos = sepEnd + unit.length;
    copies++;
  }
  return copies >= 4;
}

/**
 * Collapses single-unit repetition loops (e.g. "設定、設定、設定、設定") down to one copy,
 * while leaving contiguous, comma-grouped, or space-grouped large numbers
 * (e.g. "10000", "1,000,000", "1 000 000 000 000") untouched.
 */
function collapseSingleUnitRepetition(text: string): string {
  return text.replace(SINGLE_UNIT_REPEAT_LOOP, (match, unit: string) => {
    if (INT_TOKEN_RE.test(unit) && !isSpacedDigitLoop(match, unit)) {
      return match;
    }
    return unit;
  });
}

/** Collapses multi-word phrase loops (e.g. "cái gì, cái gì, cái gì, cái gì...") down to one copy. */
function collapseMultiWordRepetition(text: string): string {
  const words = scanWordSpans(text);
  if (words.length < MIN_PHRASE_REPEATS * 2) return text;

  let out = '';
  let cursor = 0;
  let i = 0;

  while (i < words.length) {
    let matchedPeriod = 0;
    let matchedRepeats = 0;

    for (let period = 2; period <= MAX_PHRASE_REPEAT_WORDS; period++) {
      if (i + period * MIN_PHRASE_REPEATS > words.length) break;
      if (!isSoftRange(text, words, i, i + period)) continue;
      // Leave space-grouped large numbers (e.g. eight "000" groups) untouched.
      let allLargeIntGroups = true;
      for (let k = 0; k < period; k++) {
        if (!(INT_TOKEN_RE.test(words[i + k].raw) && words[i + k].raw.length >= 3)) {
          allLargeIntGroups = false;
          break;
        }
      }
      if (allLargeIntGroups) continue;

      let repeats = 1;
      while (i + (repeats + 1) * period <= words.length) {
        const prevEnd = i + repeats * period - 1;
        const nextStart = i + repeats * period;
        if (!SOFT_SEP_RE.test(text.slice(words[prevEnd].end, words[nextStart].start))) break;
        if (!isSoftRange(text, words, nextStart, nextStart + period)) break;

        let same = true;
        for (let k = 0; k < period; k++) {
          if (words[i + k].norm !== words[nextStart + k].norm) {
            same = false;
            break;
          }
        }
        if (!same) break;
        repeats++;
      }

      if (repeats >= MIN_PHRASE_REPEATS) {
        matchedPeriod = period;
        matchedRepeats = repeats;
        break;
      }
    }

    if (matchedPeriod > 0) {
      const keepEnd = words[i + matchedPeriod - 1].end;
      out += text.slice(cursor, keepEnd);
      let nextIdx = i + matchedPeriod * matchedRepeats;
      // Drop a truncated trailing fragment of the same loop cut off by max_new_tokens.
      const rem = words.length - nextIdx;
      if (rem > 0 && rem < matchedPeriod) {
        const sepBeforeTail = text.slice(words[nextIdx - 1].end, words[nextIdx].start);
        if (SOFT_SEP_RE.test(sepBeforeTail) && isSoftRange(text, words, nextIdx, words.length)) {
          let isPrefix = true;
          for (let k = 0; k < rem; k++) {
            if (words[nextIdx + k].norm !== words[i + k].norm) {
              isPrefix = false;
              break;
            }
          }
          if (isPrefix) nextIdx = words.length;
        }
      }
      cursor = nextIdx < words.length ? words[nextIdx - 1].end : text.length;
      if (nextIdx >= words.length) {
        // Drop any trailing punctuation left dangling after the collapsed loop tail.
        return out.replace(/[\s、,，]+$/u, '');
      }
      i = nextIdx;
      continue;
    }

    i++;
  }

  out += text.slice(cursor);
  return out;
}

/** Collapses runaway ASR counting hallucinations (e.g. "tháng 6, 7, 8, 9, ... 69,") down to the first number. */
function collapseCountingLoop(text: string): string {
  const words = scanWordSpans(text);
  if (words.length < MIN_COUNTING_RUN) return text;

  let out = '';
  let cursor = 0;
  let i = 0;

  while (i < words.length) {
    if (!INT_TOKEN_RE.test(words[i].raw)) {
      i++;
      continue;
    }
    let j = i;
    let prevVal = Number(words[i].raw);
    while (j + 1 < words.length && INT_TOKEN_RE.test(words[j + 1].raw)) {
      if (!SOFT_SEP_RE.test(text.slice(words[j].end, words[j + 1].start))) break;
      const nextVal = Number(words[j + 1].raw);
      if (nextVal !== prevVal + 1) break;
      prevVal = nextVal;
      j++;
    }
    const runLen = j - i + 1;
    if (runLen >= MIN_COUNTING_RUN) {
      out += text.slice(cursor, words[i].end);
      if (j + 1 >= words.length) {
        return out.replace(/[\s、,，]+$/u, '');
      }
      cursor = words[j].end;
      i = j + 1;
      continue;
    }
    i = j + 1;
  }

  out += text.slice(cursor);
  return out;
}

/**
 * Collapses runaway ASR decoder loops — single-unit repeats ("設定、設定、設定、設定…"),
 * multi-word phrase loops ("cái gì, cái gì, cái gì, cái gì…"), and monotonic counting
 * hallucinations ("tháng 6, 7, 8, 9, ..., 69") — while preserving real speech before the loop.
 */
export function collapseAsrRepetition(raw: string): string {
  const step1 = collapseSingleUnitRepetition(raw);
  const step2 = collapseMultiWordRepetition(step1);
  const step3 = collapseCountingLoop(step2);
  return step3.replace(/\s+/g, ' ').trim();
}

/**
 * Returns true when an ASR transcript contains no actual speech (empty,
 * punctuation only, bracketed non-speech tags only, or a single letter
 * repeated 4+ times).
 */
export function isAsrHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  const clauses = trimmed
    .replace(NON_SPEECH_TAG_RE, ' ')
    .split(/\.+(?=\s|$)|[!?。！？\n]+/u)
    .map(normalizeClause)
    .filter((s) => s.length > 0);

  if (clauses.length === 0) return true;
  return clauses.every(isNonSpeechOrFiller);
}

/**
 * Runs hallucination filtering before and after repetition collapse so repeated
 * single-letter fillers ("eeeee", "ああああああ") are rejected rather than
 * collapsing down to a single character and slipping past the filter.
 */
export function sanitizeAsrTranscript(raw: string): string {
  if (isAsrHallucination(raw)) return '';
  const text = collapseAsrRepetition(raw);
  return isAsrHallucination(text) ? '' : text;
}
