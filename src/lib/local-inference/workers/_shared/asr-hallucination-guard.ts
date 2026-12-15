/**
 * Three-layer ASR hallucination guard for local WebGPU & WASM speech recognizers:
 *
 *   1. Audio-level energy floor (`computeAudioEnergy` / `isSilentAudio`):
 *      Silero VAD can occasionally trigger on ambient fan hum, mic clicks, or
 *      near-silent tails. Skipping segments below the silence floor before
 *      running the ASR encoder saves GPU cycles and prevents silence-induced
 *      hallucinations.
 *
 *   2. Runaway repetition collapser (`collapseAsrRepetition`):
 *      Autoregressive ASR decoders can fall into degenerate single-unit loops
 *      ("設定、設定、設定、設定…"), multi-word phrase loops ("cái gì, cái gì, …"),
 *      or monotonic counting loops ("6, 7, 8, 9, …, 69"). Collapsing the loop
 *      down to a single copy recovers legitimate speech spoken before the loop.
 *
 *   3. Text-level phantom-outro filter (`isAsrHallucination`):
 *      Models trained heavily on YouTube / broadcast audio (Qwen3-ASR, Whisper,
 *      Cohere Transcribe, Moonshine) frequently hallucinate stock video outros
 *      ("Hẹn gặp lại các bạn trong những video tiếp theo.",
 *      "ご視聴ありがとうございました。", "Thank you for watching.") on quiet or
 *      noisy segments. Matching per sentence against normalized phantom phrases
 *      drops stock hallucinations without ever discarding real meeting utterances.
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
 * Known stock YouTube / broadcast subtitle phantom sentences produced by ASR
 * models on silence or background noise (VI / JA / EN).
 * Never include normal meeting phrases (e.g. お疲れ様でした / よろしくお願いします alone).
 */
const PHANTOM_SENTENCES = new Set<string>([
  // Vietnamese YouTube / subtitle outros
  'hẹn gặp lại các bạn trong những video tiếp theo',
  'hẹn gặp lại các bạn ở những video tiếp theo',
  'hẹn gặp lại các bạn trong các video tiếp theo',
  'hẹn gặp lại các bạn trong video tiếp theo',
  'hẹn gặp lại các bạn ở video tiếp theo',
  'hẹn gặp lại các bạn trong những clip tiếp theo',
  'hẹn gặp lại mọi người trong những video tiếp theo',
  'cảm ơn các bạn đã theo dõi',
  'cảm ơn các bạn đã theo dõi video',
  'cảm ơn các bạn đã theo dõi và hẹn gặp lại',
  'cảm ơn các bạn đã xem video',
  'cảm ơn các bạn đã xem video này',
  'cảm ơn các bạn đã lắng nghe',
  'cảm ơn các bạn đã lắng nghe và hẹn gặp lại',
  'cảm ơn mọi người đã theo dõi',
  'cảm ơn quý vị đã theo dõi',
  'cảm ơn quý vị và các bạn đã theo dõi',
  'hãy đăng ký kênh',
  'đừng quên đăng ký kênh',
  'nhớ đăng ký kênh',
  'hãy like và đăng ký kênh',
  'hãy subscribe cho kênh',
  'đăng ký kênh để không bỏ lỡ những video tiếp theo',
  'hãy đăng ký kênh để không bỏ lỡ những video tiếp theo',
  'hãy nhấn đăng ký kênh',
  'nhấn chuông thông báo',
  'ghiền mì gõ',
  'hãy subscribe cho kênh ghiền mì gõ để không bỏ lỡ những video hấp dẫn',

  // Japanese YouTube / TV subtitle outros
  'ご視聴ありがとうございました',
  'ご視聴ありがとうございます',
  '最後までご視聴ありがとうございました',
  '最後までご視聴いただきありがとうございました',
  'ご視聴いただきありがとうございました',
  '次回の動画でお会いしましょう',
  'また次回の動画でお会いしましょう',
  '次の動画でお会いしましょう',
  'また次の動画でお会いしましょう',
  'チャンネル登録よろしくお願いします',
  'チャンネル登録お願いします',
  'チャンネル登録をお願いいたします',
  'チャンネル登録と高評価よろしくお願いします',
  '高評価とチャンネル登録よろしくお願いします',
  '高評価よろしくお願いします',
  '字幕',
  '字幕作成',

  // English YouTube / subtitle outros
  'thank you for watching',
  'thanks for watching',
  'thank you for watching this video',
  'thanks for watching this video',
  'thanks for watching and see you in the next video',
  'thank you for watching and see you in the next video',
  'see you in the next video',
  'please subscribe',
  'like and subscribe',
  'please like and subscribe',
  'dont forget to subscribe',
  'subtitles by',
  'captioned by',
]);

/** Prefix patterns for subtitle-credit hallucinations (e.g. "Phụ đề được thực hiện bởi ..."). */
const PHANTOM_PREFIXES = [
  'phụ đề được thực hiện bởi',
  'phụ đề bởi',
  'biên dịch bởi',
  'subtitles by ',
  'translated by ',
  'captioned by ',
  'amara org',
  'hãy subscribe cho kênh',
];

/** Bracketed non-speech tags like `[音楽]`, `(music)`, `(applause)`, `♪ ... ♪`. */
const NON_SPEECH_TAG_RE = /(?:\[[^\]]*\]|\([^)]*\)|（[^）]*）|【[^】]*】|♪[^♪]*♪)/g;

/** Normalizes a single sentence for exact phantom matching (Unicode NFC, lowercase, no punctuation). */
function normalizeSentence(raw: string): string {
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

/** True when a normalized sentence matches a known YouTube/subtitle hallucination. */
function isPhantomSentence(norm: string): boolean {
  if (!norm) return true;
  if (PHANTOM_SENTENCES.has(norm)) return true;
  if (PHANTOM_PREFIXES.some((p) => norm.startsWith(p))) return true;
  // Single repeated filler vowel / kana hallucination (e.g. "あああああ", "ええええ", "eeeee")
  const compact = norm.replace(/\s+/g, '');
  if (compact.length >= 4 && /^([あいうえおんア-ンーaeiouhm])\1+$/u.test(compact)) return true;
  return false;
}

/** Matches a 1–12 char non-space unit repeated 4+ consecutive times (with optional comma/space delimiters). */
const SINGLE_UNIT_REPEAT_LOOP = /([^\s、,，。！？!?]{1,12})(?:[\s、,，]*\1){3,}/gu;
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

/**
 * Collapses single-unit repetition loops (e.g. "設定、設定、設定、設定") down to one copy,
 * while leaving contiguous or thousands-separated numbers (e.g. "10000", "1,000,000") untouched.
 */
function collapseSingleUnitRepetition(text: string): string {
  return text.replace(SINGLE_UNIT_REPEAT_LOOP, (match, unit: string) => {
    if (INT_TOKEN_RE.test(unit)) {
      const spacedDigitLoop = new RegExp(`^${unit}(?:(?:\\s+|[,，]?[\\s、][\\s,，、]*)${unit}){3,}$`, 'u');
      if (!spacedDigitLoop.test(match)) return match;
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
 * Returns true when an ASR transcript is a known silence/noise hallucination
 * (non-speech tags only, repeated single character, or composed exclusively of
 * stock YouTube/broadcast phantom outro sentences).
 */
export function isAsrHallucination(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  // Split into sentence-like clauses so multi-sentence stock outros like
  // "Cảm ơn các bạn đã theo dõi. Hẹn gặp lại các bạn trong những video tiếp theo."
  // or "ご視聴ありがとうございました。次回の動画でお会いしましょう。" are caught cleanly.
  const sentences = trimmed
    .replace(NON_SPEECH_TAG_RE, ' ')
    .split(/\.+(?=\s|$)|[!?。！？\n]+/u)
    .map(normalizeSentence)
    .filter((s) => s.length > 0);

  if (sentences.length === 0) return true;
  return sentences.every(isPhantomSentence);
}
